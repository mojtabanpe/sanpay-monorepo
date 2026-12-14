import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { createHash, randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import {
  HotelBooking,
  Payment,
  Prisma,
  Store,
} from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  TomanClientService,
  TomanTransferItemInput,
} from './toman-client.service';

import {
  tomanLog,
  tomanOperation,
  tomanError,
  tomanErrorCodes,
  withTomanTrace,
} from '../toman/toman-log';

const IRAN_TIME_ZONE = 'Asia/Tehran';
const SUCCESS_STATUS = 6;
const FINAL_FAILURE_STATUSES = new Set([8, 9, 10, 11, 20, 30, 40, 41]);

type Group = {
  type: 'STORE' | 'HOTELYAR' | 'EGHAMAT24';
  key: string;
  storeId?: string;
  name: string;
  iban: string;
  amount: bigint;
  paymentIds: string[];
  bookingIds: string[];
};
type BeneficiaryType = Group['type'];

@Injectable()
export class SettlementsService {
  private readonly logger = new Logger(SettlementsService.name);
  private reconciling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly toman: TomanClientService,
    private readonly jwt: JwtService,
  ) {}

  /** هر روز ساعت ۰۲:۰۰ به وقت تهران؛ runKey جلوی اجرای دوباره در چند replica را می‌گیرد. */
  @Cron('0 2 * * *', { timeZone: IRAN_TIME_ZONE })
  async scheduledSettlement() {
    tomanLog('settlement.schedule', {
      source: 'cron',
      enabled: this.enabled(),
      mode: this.toman.isLive() ? 'live' : 'mock',
    });
    if (!this.enabled()) return;
    const types: BeneficiaryType[] = ['STORE'];
    const weekday = this.tehranWeekday();
    if (weekday === 0) types.push('HOTELYAR', 'EGHAMAT24');
    if (weekday === 2) types.push('EGHAMAT24');
    await this.runWithKey(this.tehranDateKey(), types);
  }

  /**
   * وضعیت انتقال‌ها ناهمگام است؛ هر دقیقه دسته‌های باز (چه خودکار و چه دستی)
   * تطبیق داده می‌شوند تا مدیر نیاز به کلیک دستی «استعلام وضعیت» نداشته باشد.
   */
  @Cron('* * * * *')
  async scheduledReconciliation() {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const result = await this.reconcileOpenBatches();
      if (result.checked > 0) {
        tomanLog('settlement.poll_schedule', {
          source: 'cron',
          enabled: this.enabled(),
          count: result.checked,
        });
      }
    } finally {
      this.reconciling = false;
    }
  }

  async runNow() {
    return this.runWithKey(this.tehranDateKey(), [
      'STORE',
      'HOTELYAR',
      'EGHAMAT24',
    ]);
  }

  /**
   * فروشگاه‌های فعال با جمع خریدهای تسویه‌نشده — تا مدیر بدون پیش‌نمایش
   * تک‌تک ببیند کدام فروشگاه چیزی برای تسویه دارد و گروهی انتخاب کند.
   */
  async stores() {
    const [stores, pending] = await Promise.all([
      this.prisma.store.findMany({
        where: { isActive: true, deletedAt: null },
        select: { id: true, name: true, settlementIban: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.payment.groupBy({
        by: ['storeId'],
        where: { settlementItemId: null, settledAt: null },
        _sum: { amount: true },
        _count: { _all: true },
      }),
    ]);
    const byStore = new Map(pending.map((row) => [row.storeId, row]));
    return stores.map((store) => {
      const row = byStore.get(store.id);
      return {
        id: store.id,
        name: store.name,
        pendingAmount: Number(row?._sum.amount ?? 0n),
        pendingCount: row?._count._all ?? 0,
        ibanValid: this.validIban(store.settlementIban) !== null,
      };
    });
  }

  /**
   * پیش‌نمایش چند فروشگاه در یک درخواست. هر فروشگاه توکن امضاشدهٔ خودش را
   * می‌گیرد و جدا اجرا می‌شود (`runManual`)، پس ضمانت‌های تسویهٔ تکی سر
   * جایش است؛ فروشگاهی که خطا دارد (بدون خرید، شبای نامعتبر) کنار می‌رود.
   */
  async previewStores(storeIds: string[]) {
    const previews: Awaited<ReturnType<SettlementsService['previewStore']>>[] =
      [];
    const skipped: { storeId: string; storeName: string; error: string }[] =
      [];
    for (const storeId of [...new Set(storeIds)]) {
      try {
        previews.push(await this.previewStore(storeId));
      } catch (error) {
        if (!(error instanceof BadRequestException)) throw error;
        const store = await this.prisma.store.findUnique({
          where: { id: storeId },
          select: { name: true },
        });
        skipped.push({
          storeId,
          storeName: store?.name ?? storeId,
          error: error.message,
        });
      }
    }
    return { previews, skipped };
  }

  async previewStore(storeId: string) {
    const snapshot = await this.storeSnapshot(this.prisma, storeId);
    const requestId = randomUUID();
    const previewToken = await this.jwt.signAsync(
      {
        purpose: 'store-settlement-preview',
        storeId,
        requestId,
        snapshot: snapshot.hash,
        environment: this.environmentHash(),
      },
      { expiresIn: '5m' },
    );
    return {
      storeId,
      storeName: snapshot.store.name,
      beneficiaryName: snapshot.group.name,
      destinationIban: snapshot.group.iban,
      paymentCount: snapshot.payments.length,
      totalAmount: Number(snapshot.group.amount),
      previewToken,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      mode: this.toman.isLive() ? 'live' : 'mock',
      apiUrl:
        process.env.TOMAN_API_URL ||
        'https://dbank-staging.qcluster.org/api/v1',
    };
  }

  /** A signed snapshot and serializable claim bind approval to exactly one store. */
  async runManual(storeId: string, previewToken: string) {
    return tomanOperation(
      'settlement.manual',
      { storeId, source: 'manual' },
      () => this.runManualImpl(storeId, previewToken),
    );
  }

  private async runManualImpl(storeId: string, previewToken: string) {
    let approval: {
      purpose: string;
      storeId: string;
      requestId: string;
      snapshot: string;
      environment: string;
    };
    try {
      approval = await this.jwt.verifyAsync(previewToken);
    } catch {
      throw new BadRequestException(
        'پیش‌نمایش معتبر نیست یا منقضی شده؛ دوباره پیش‌نمایش بگیرید.',
      );
    }
    if (
      approval.purpose !== 'store-settlement-preview' ||
      approval.storeId !== storeId ||
      !approval.requestId ||
      approval.environment !== this.environmentHash()
    ) {
      throw new BadRequestException(
        'پیش‌نمایش با فروشگاه یا تنظیمات فعلی مطابقت ندارد.',
      );
    }
    const runKey = `store-manual-${approval.requestId}`;
    let result: { id: string; created: boolean };
    try {
      result = await this.prisma.$transaction(
        async (tx) => {
          const existing = await tx.settlementBatch.findUnique({
            where: { runKey },
          });
          if (existing) return { id: existing.id, created: false };
          const snapshot = await this.storeSnapshot(tx, storeId);
          if (snapshot.hash !== approval.snapshot) {
            throw new ConflictException(
              'مبلغ یا حساب مقصد تغییر کرده است؛ دوباره پیش‌نمایش بگیرید.',
            );
          }
          const batch = await tx.settlementBatch.create({
            data: { runKey, totalAmount: snapshot.group.amount, itemCount: 1 },
          });
          const item = await tx.settlementItem.create({
            data: {
              batchId: batch.id,
              beneficiaryType: 'STORE',
              beneficiaryKey: storeId,
              storeId,
              beneficiaryName: snapshot.group.name,
              destinationIban: snapshot.group.iban,
              amount: snapshot.group.amount,
              trackerId: `sp-${randomUUID().replace(/-/g, '')}`,
            },
          });
          const claimed = await tx.payment.updateMany({
            where: {
              id: { in: snapshot.payments.map((payment) => payment.id) },
              storeId,
              settlementItemId: null,
              settledAt: null,
            },
            data: { settlementItemId: item.id },
          });
          if (claimed.count !== snapshot.payments.length) {
            throw new ConflictException(
              'این خریدها در حال تسویه هستند؛ فهرست را تازه کنید.',
            );
          }
          return { id: batch.id, created: true };
        },
        { isolationLevel: 'Serializable' },
      );
    } catch (error) {
      const existing = await this.prisma.settlementBatch.findUnique({
        where: { runKey },
      });
      if (existing) return this.one(existing.id);
      if (
        ['P2034', 'P2002'].includes((error as { code?: string }).code ?? '')
      ) {
        throw new ConflictException(
          'تسویهٔ هم‌زمان ثبت شد؛ فهرست را تازه کنید.',
        );
      }
      throw error;
    }
    // Replaying the same approval only reads its batch; it never sends again.
    if (result.created) {
      await this.submitBatch(result.id);
      await this.reconcileBatch(result.id);
    }
    return this.one(result.id);
  }

  private environmentHash() {
    return createHash('sha256')
      .update(
        JSON.stringify([
          process.env.TOMAN_MODE,
          process.env.TOMAN_API_URL,
          process.env.TOMAN_AUTH_URL,
          process.env.TOMAN_USERNAME,
          process.env.TOMAN_CLIENT_ID,
        ]),
      )
      .digest('hex');
  }

  private async storeSnapshot(
    db: Pick<PrismaService, 'store' | 'payment'>,
    storeId: string,
  ) {
    const store = await db.store.findFirst({
      where: { id: storeId, isActive: true, deletedAt: null },
    });
    if (!store) throw new BadRequestException('فروشگاه فعال پیدا نشد.');
    if (!this.validIban(store.settlementIban))
      throw new BadRequestException('شبای تسویهٔ فروشگاه معتبر نیست.');
    const payments = await db.payment.findMany({
      where: { storeId, settlementItemId: null, settledAt: null },
      orderBy: { id: 'asc' },
      include: { store: true },
    });
    if (!payments.length)
      throw new BadRequestException('این فروشگاه خرید تسویه‌نشده ندارد.');
    const group = this.groups(payments, [])[0];
    this.toSafeRial(group.amount);
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          storeId,
          group.name,
          group.iban,
          payments.map((payment) => [payment.id, payment.amount.toString()]),
        ]),
      )
      .digest('hex');
    return { store, payments, group, hash };
  }

  private async runWithKey(runKey: string, types: BeneficiaryType[]) {
    return tomanOperation(
      'settlement.run',
      { runKey, types, mode: this.toman.isLive() ? 'live' : 'mock' },
      () => this.runWithKeyImpl(runKey, types),
    );
  }

  private async runWithKeyImpl(runKey: string, types: BeneficiaryType[]) {
    const batch = await this.prepareBatch(runKey, types);
    if (batch.itemCount === 0 || batch.status === 'COMPLETED') {
      tomanLog('settlement.skipped', {
        batchId: batch.id,
        reason:
          batch.itemCount === 0 ? 'no_eligible_items' : 'already_completed',
      });
      return this.one(batch.id);
    }
    if (!batch.submittedAt) await this.submitBatch(batch.id);
    await this.reconcileBatch(batch.id);
    return this.one(batch.id);
  }

  async list() {
    const batches = await this.prisma.settlementBatch.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { items: { orderBy: { createdAt: 'asc' } } },
    });
    return batches.map((batch) => this.serialize(batch));
  }

  /** جدول تسویه‌های داشبورد: هر سطر یک انتقال، با فیلتر و صفحه‌بندی سمت سرور */
  async listItems(query: SettlementItemQuery) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 30;
    const where = settlementItemWhere(query);
    const [rows, total, sum] = await Promise.all([
      this.prisma.settlementItem.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          batch: {
            select: {
              id: true,
              runKey: true,
              status: true,
              error: true,
              tomanBatchUuid: true,
              tomanStatus: true,
              submittedAt: true,
            },
          },
          _count: { select: { retries: true } },
        },
      }),
      this.prisma.settlementItem.count({ where }),
      this.prisma.settlementItem.aggregate({ where, _sum: { amount: true } }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        beneficiaryName: row.beneficiaryName,
        beneficiaryType: row.beneficiaryType,
        amount: Number(row.amount),
        status: row.status,
        followUpCode: row.followUpCode,
        error: row.error,
        createdAt: row.createdAt,
        settledAt: row.settledAt,
        retryOfId: row.retryOfId,
        trackerId: row.trackerId,
        retried: row._count.retries > 0,
        batch: {
          ...row.batch,
          canResume:
            row.batch.status === 'FAILED' &&
            !row.batch.submittedAt &&
            ![-2, -3].includes(row.batch.tomanStatus ?? 0),
          canInquire: !!row.batch.tomanBatchUuid,
        },
      })),
      total,
      sumAmount: Number(sum._sum.amount ?? 0),
    };
  }

  async one(id: string) {
    const batch = await this.prisma.settlementBatch.findUniqueOrThrow({
      where: { id },
      include: { items: { orderBy: { createdAt: 'asc' } } },
    });
    return this.serialize(batch);
  }

  async reconcileOpenBatches() {
    return tomanOperation(
      'settlement.reconcile_scan',
      { source: 'reconcile' },
      () => this.reconcileOpenBatchesImpl(),
    );
  }

  private async reconcileOpenBatchesImpl() {
    const batches = await this.prisma.settlementBatch.findMany({
      where: {
        OR: [
          { status: { in: ['SUBMITTED', 'PROCESSING'] } },
          {
            status: 'FAILED',
            tomanStatus: { in: [-2, -3] },
            items: { some: { status: { notIn: ['SUCCEEDED', 'FAILED'] } } },
          },
          {
            status: 'FAILED',
            submittedAt: null,
            tomanBatchUuid: { not: null },
          },
        ],
      },
      select: {
        id: true,
        status: true,
        submittedAt: true,
        tomanBatchUuid: true,
        tomanStatus: true,
      },
    });
    for (const batch of batches) {
      try {
        if (
          batch.status === 'FAILED' &&
          !batch.submittedAt &&
          batch.tomanBatchUuid &&
          ![-2, -3].includes(batch.tomanStatus ?? 0)
        ) {
          await this.resumeFailedBatch(batch.id, 'reconcile');
          continue;
        }
        await this.reconcileBatch(batch.id);
      } catch (error) {
        this.logger.error(`Reconcile ${batch.id} failed`, error);
      }
    }
    return { checked: batches.length };
  }

  async reconcileBatch(batchId: string) {
    return tomanOperation('settlement.reconcile', { batchId }, () =>
      this.reconcileBatchImpl(batchId),
    );
  }

  private async reconcileBatchImpl(batchId: string) {
    const batch = await this.prisma.settlementBatch.findUniqueOrThrow({
      where: { id: batchId },
      include: { items: true },
    });
    if (!batch.tomanBatchUuid) return this.one(batchId);

    const remoteBatch = await this.toman.getBatch(batch.tomanBatchUuid);
    const terminalBatch = [-2, -3].includes(remoteBatch.status);
    const codes = tomanErrorCodes(remoteBatch.errors);
    const batchError = terminalBatch
      ? `پردازش دسته در تومان ناموفق است (وضعیت ${remoteBatch.status})؛ نتیجه هر حواله باید جداگانه بررسی شود.${codes.length ? ` کد خطا: ${codes.join('، ')}` : ''}`
      : null;
    await this.prisma.settlementBatch.update({
      where: { id: batchId },
      data: {
        tomanStatus: remoteBatch.status,
        ...(terminalBatch ? { status: 'FAILED', error: batchError } : {}),
      },
    });
    // A failed container may already have created transfers. Never infer item
    // failure (or allow a new payment) from the batch status alone.

    // An uncommitted batch must stay failed/building during a read-only inquiry.
    if (!batch.submittedAt && remoteBatch.status === 1)
      return this.one(batchId);

    let remoteTrackers: Set<string> | undefined;
    for (const item of batch.items.filter(
      (row) => !['SUCCEEDED', 'FAILED'].includes(row.status),
    )) {
      try {
        const transfer = await withTomanTrace(
          { itemId: item.id, trackerId: item.trackerId },
          () => this.toman.getTransfer(item.trackerId),
        );
        tomanLog('settlement.transfer_observed', {
          itemId: item.id,
          trackerId: item.trackerId,
          ref: transfer.uuid,
          previousStatus: item.status,
          providerStatus: transfer.status,
          amountToman: item.amount,
        });
        if (transfer.status === SUCCESS_STATUS) {
          const settledAt = new Date();
          await this.prisma.$transaction([
            this.prisma.settlementItem.update({
              where: { id: item.id },
              data: {
                status: 'SUCCEEDED',
                tomanStatus: transfer.status,
                tomanTransferUuid: transfer.uuid,
                followUpCode: transfer.follow_up_code,
                receiptLink: transfer.receipt_link,
                settledAt,
                error: null,
              },
            }),
            this.prisma.payment.updateMany({
              where: { settlementItemId: item.id, settledAt: null },
              data: { settledAt },
            }),
            this.prisma.hotelBooking.updateMany({
              where: { settlementItemId: item.id, settledAt: null },
              data: { settledAt, settlementBatchId: batchId },
            }),
          ]);
        } else if (FINAL_FAILURE_STATUSES.has(transfer.status)) {
          await this.prisma.settlementItem.update({
            where: { id: item.id },
            data: {
              status: 'FAILED',
              tomanStatus: transfer.status,
              tomanTransferUuid: transfer.uuid,
              error: `Toman transfer status: ${transfer.status}`,
            },
          });
        } else {
          await this.prisma.settlementItem.update({
            where: { id: item.id },
            data: {
              status: transfer.status === 12 ? 'UNKNOWN' : 'PROCESSING',
              error: null,
              tomanStatus: transfer.status,
              tomanTransferUuid: transfer.uuid,
            },
          });
        }
        tomanLog('settlement.transfer_persisted', {
          itemId: item.id,
          trackerId: item.trackerId,
          providerStatus: transfer.status,
        });
      } catch (error) {
        tomanLog(
          'settlement.transfer_failed',
          { itemId: item.id, trackerId: item.trackerId, ...tomanError(error) },
          'error',
        );
        this.logger.warn(
          `Transfer ${item.trackerId} is not queryable yet: ${this.message(error)}`,
        );
        // Provably never sent: the batch is dead at Toman (-2/-3), this item was
        // never accepted by add-items (no tomanItemUuid), Toman has no transfer
        // for its tracker (404) and the batch's own item list lacks it. Only
        // then is it a final failure, so «تلاش مجدد» can pay it in a new batch.
        if (
          terminalBatch &&
          !item.tomanItemUuid &&
          tomanError(error).httpStatus === 404
        ) {
          remoteTrackers ??= new Set(
            (await this.toman.listBatchItems(batch.tomanBatchUuid)).map(
              (row) => row.tracker_id,
            ),
          );
          if (!remoteTrackers.has(item.trackerId)) {
            tomanLog('settlement.item_never_sent', {
              itemId: item.id,
              trackerId: item.trackerId,
              providerStatus: remoteBatch.status,
            });
            await this.prisma.settlementItem.updateMany({
              where: {
                id: item.id,
                status: { notIn: ['SUCCEEDED', 'FAILED'] },
              },
              data: {
                status: 'FAILED',
                error:
                  'این حواله هرگز در تومان ثبت نشد (دسته در تومان ناموفق است و حواله‌ای با این شناسه وجود ندارد)؛ می‌توانید تلاش مجدد کنید.',
              },
            });
            continue;
          }
        }
        await this.prisma.settlementItem.updateMany({
          where: { id: item.id, status: { notIn: ['SUCCEEDED', 'FAILED'] } },
          data: {
            ...(terminalBatch ? { status: 'UNKNOWN' } : {}),
            error: terminalBatch
              ? 'نتیجه این حواله هنوز مشخص نیست؛ با شناسه دسته و شناسه حواله از تومان پیگیری کنید. تا تأیید شکست نهایی دوباره پرداخت نکنید.'
              : 'استعلام وضعیت انتقال ناموفق بود؛ دوباره استعلام کنید.',
          },
        });
      }
    }
    await this.refreshBatchStatus(batchId);
    if (terminalBatch) {
      await this.prisma.settlementBatch.update({
        where: { id: batchId },
        data: { error: batchError },
      });
    }
    return this.one(batchId);
  }

  /** Resume only uncommitted work, retaining payments and tracker IDs.
   * The claim is shared by manual recovery and the reconciliation worker.
   * Always inquire before continuing a known remote batch: a commit timeout
   * may mean Toman has already accepted the transfer.
   */
  async resumeFailedBatch(
    batchId: string,
    source: 'manual' | 'reconcile' = 'manual',
  ) {
    return tomanOperation(
      'settlement.resume',
      { batchId, source },
      async () => {
        const claimed = await this.prisma.settlementBatch.updateMany({
          where: {
            id: batchId,
            status: 'FAILED',
            submittedAt: null,
            items: {
              some: {},
              every: { status: { in: ['CREATED', 'SUBMITTED'] } },
            },
          },
          data: { status: 'BUILDING' },
        });
        if (claimed.count !== 1) {
          throw new ConflictException(
            'این دسته قابل ادامه ارسال نیست یا ارسال آن قبلاً شروع شده است؛ وضعیت را تازه کنید.',
          );
        }
        try {
          const batch = await this.prisma.settlementBatch.findUniqueOrThrow({
            where: { id: batchId },
          });
          let shouldSubmit = true;
          if (batch.tomanBatchUuid) {
            const remote = await this.toman.getBatch(batch.tomanBatchUuid);
            if ([2, 3, 4].includes(remote.status)) {
              shouldSubmit = false;
              await this.prisma.settlementBatch.update({
                where: { id: batchId },
                data: {
                  status: 'SUBMITTED',
                  submittedAt: new Date(),
                  error: null,
                },
              });
            } else if ([-2, -3].includes(remote.status)) {
              await this.reconcileBatch(batchId);
              return this.one(batchId);
            } else if (remote.status !== 1) {
              throw new BadRequestException(
                `دسته در تومان قابل ادامه نیست (وضعیت ${remote.status})؛ وضعیت را استعلام کنید.`,
              );
            }
          }
          if (shouldSubmit) await this.submitBatch(batchId);
          await this.reconcileBatch(batchId);
          return this.one(batchId);
        } catch (error) {
          // Includes inquiry failures before submitBatch: do not strand BUILDING.
          await this.prisma.settlementBatch.updateMany({
            where: { id: batchId, status: 'BUILDING' },
            data: { status: 'FAILED', error: this.message(error) },
          });
          throw error;
        }
      },
    );
  }

  async retryFailedItem(itemId: string) {
    const previous = await this.prisma.settlementItem.findUnique({
      where: { id: itemId },
      include: {
        payments: { select: { id: true } },
        hotelBookings: { select: { id: true } },
      },
    });
    if (!previous || previous.status !== 'FAILED') {
      throw new BadRequestException(
        'فقط تسویهٔ ناموفق نهایی قابل تلاش مجدد است',
      );
    }

    const runKey = `retry-${previous.id}`;
    const existing = await this.prisma.settlementBatch.findUnique({
      where: { runKey },
    });
    if (existing) return this.one(existing.id);
    const batch = await this.prisma
      .$transaction(async (tx) => {
        const created = await tx.settlementBatch.create({
          data: { runKey, totalAmount: previous.amount, itemCount: 1 },
        });
        const id = randomUUID();
        const item = await tx.settlementItem.create({
          data: {
            id,
            batchId: created.id,
            beneficiaryType: previous.beneficiaryType,
            beneficiaryKey: previous.beneficiaryKey,
            storeId: previous.storeId,
            beneficiaryName: previous.beneficiaryName,
            destinationIban: previous.destinationIban,
            amount: previous.amount,
            trackerId: `sp-${id.replace(/-/g, '')}`,
            retryOfId: previous.id,
          },
        });
        if (previous.payments.length) {
          await tx.payment.updateMany({
            where: { id: { in: previous.payments.map((row) => row.id) } },
            data: { settlementItemId: item.id },
          });
        }
        if (previous.hotelBookings.length) {
          await tx.hotelBooking.updateMany({
            where: { id: { in: previous.hotelBookings.map((row) => row.id) } },
            data: { settlementItemId: item.id, settlementBatchId: created.id },
          });
        }
        return created;
      })
      .catch(async (error: unknown) => {
        if ((error as { code?: string }).code === 'P2002') {
          throw new ConflictException(
            'تلاش مجدد قبلاً ثبت شده است؛ فهرست را تازه کنید.',
          );
        }
        throw error;
      });
    await this.submitBatch(batch.id);
    await this.reconcileBatch(batch.id);
    return this.one(batch.id);
  }

  private async prepareBatch(runKey: string, types: BeneficiaryType[]) {
    const existing = await this.prisma.settlementBatch.findUnique({
      where: { runKey },
    });
    if (existing) return existing;

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const duplicate = await tx.settlementBatch.findUnique({
            where: { runKey },
          });
          if (duplicate) return duplicate;
          const payments = await tx.payment.findMany({
            where: types.includes('STORE')
              ? { settlementItemId: null }
              : { id: { in: [] } },
            include: { store: true },
            orderBy: { createdAt: 'asc' },
          });
          const providerTypes = [
            ...(types.includes('HOTELYAR') ? ['hy' as const] : []),
            ...(types.includes('EGHAMAT24') ? ['eg' as const] : []),
          ];
          const bookings = await tx.hotelBooking.findMany({
            where: {
              provider: { in: providerTypes },
              settlementItemId: null,
              payable: { gt: 0 },
              status: { in: ['CONFIRMED', 'CANCELED'] },
              // لغوی که مبلغ برگشتی‌اش نامعلوم است تا بررسی انسانی پرداخت نمی‌شود
              refundReviewRequired: false,
            },
            orderBy: { createdAt: 'asc' },
          });
          const groups = this.groups(payments, bookings);
          tomanLog('settlement.eligibility', {
            count: payments.length + bookings.length,
            succeeded: groups.length,
            types,
          });
          const batch = await tx.settlementBatch.create({ data: { runKey } });
          let total = 0n;
          for (const group of groups) {
            const id = randomUUID();
            const item = await tx.settlementItem.create({
              data: {
                id,
                batchId: batch.id,
                beneficiaryType: group.type,
                beneficiaryKey: group.key,
                storeId: group.storeId,
                beneficiaryName: group.name,
                destinationIban: group.iban,
                amount: group.amount,
                trackerId: `sp-${id.replace(/-/g, '')}`,
              },
            });
            if (group.paymentIds.length) {
              await tx.payment.updateMany({
                where: { id: { in: group.paymentIds }, settlementItemId: null },
                data: { settlementItemId: item.id },
              });
            }
            if (group.bookingIds.length) {
              await tx.hotelBooking.updateMany({
                where: { id: { in: group.bookingIds }, settlementItemId: null },
                data: {
                  settlementItemId: item.id,
                  settlementBatchId: batch.id,
                },
              });
            }
            total += group.amount;
          }
          return tx.settlementBatch.update({
            where: { id: batch.id },
            data: groups.length
              ? { totalAmount: total, itemCount: groups.length }
              : { status: 'COMPLETED', completedAt: new Date() },
          });
        },
        { isolationLevel: 'Serializable' },
      );
    } catch (error) {
      const raced = await this.prisma.settlementBatch.findUnique({
        where: { runKey },
      });
      if (raced) return raced;
      throw error;
    }
  }

  private groups(
    payments: Array<Payment & { store: Store }>,
    bookings: HotelBooking[],
  ): Group[] {
    const map = new Map<string, Group>();
    for (const payment of payments) {
      const iban = this.validIban(payment.store.settlementIban);
      if (!iban) {
        tomanLog(
          'settlement.ineligible',
          {
            storeId: payment.storeId,
            paymentId: payment.id,
            reason: 'missing_or_invalid_iban',
          },
          'warn',
        );
        continue;
      }
      const key = `STORE:${payment.storeId}`;
      const group: Group = map.get(key) ?? {
        type: 'STORE' as const,
        key: payment.storeId,
        storeId: payment.storeId,
        name: payment.store.settlementOwnerName || payment.store.name,
        iban,
        amount: 0n,
        paymentIds: [],
        bookingIds: [],
      };
      group.amount += payment.amount;
      group.paymentIds.push(payment.id);
      map.set(key, group);
    }
    for (const booking of bookings) {
      const isHotelyar = booking.provider === 'hy';
      const iban = this.validIban(
        process.env[
          isHotelyar ? 'TOMAN_HOTELYAR_IBAN' : 'TOMAN_EGHAMAT24_IBAN'
        ],
      );
      if (!iban) {
        tomanLog(
          'settlement.ineligible',
          {
            beneficiaryType: isHotelyar ? 'HOTELYAR' : 'EGHAMAT24',
            reason: 'missing_or_invalid_iban',
          },
          'warn',
        );
        continue;
      }
      const type = isHotelyar ? 'HOTELYAR' : 'EGHAMAT24';
      const key = `${type}:${booking.provider}`;
      const group: Group = map.get(key) ?? {
        type,
        key: booking.provider,
        name:
          process.env[
            isHotelyar ? 'TOMAN_HOTELYAR_NAME' : 'TOMAN_EGHAMAT24_NAME'
          ] || (isHotelyar ? 'هتل‌یار' : 'اقامت۲۴'),
        iban,
        amount: 0n,
        paymentIds: [],
        bookingIds: [],
      };
      group.amount += booking.payable;
      group.bookingIds.push(booking.id);
      map.set(key, group);
    }
    return [...map.values()];
  }

  private async submitBatch(batchId: string) {
    return tomanOperation(
      'settlement.submit',
      { batchId, mode: this.toman.isLive() ? 'live' : 'mock' },
      () => this.submitBatchImpl(batchId),
    );
  }

  private async submitBatchImpl(batchId: string) {
    const batch = await this.prisma.settlementBatch.findUniqueOrThrow({
      where: { id: batchId },
      include: { items: true },
    });
    try {
      // checked before anything is created at Toman, so a missing source account
      // never leaves an empty INITIATED batch behind
      const sourceIban = this.toman.sourceIban();
      if (this.toman.isLive() && !sourceIban) {
        tomanLog(
          'settlement.phase_failed',
          { phase: 'configuration', reason: 'missing_source_iban' },
          'error',
        );
        throw Object.assign(
          new Error(
            'شبای حساب مبدأ (TOMAN_SOURCE_IBAN) تنظیم نشده یا نامعتبر است.',
          ),
          { settlementPhase: 'configuration' },
        );
      }
      let tomanBatchUuid = batch.tomanBatchUuid;
      if (!tomanBatchUuid) {
        const created = await this.phase('create_batch', () =>
          this.toman.createBatch(
            this.toSafeRial(batch.totalAmount),
            batch.itemCount,
          ),
        );
        tomanBatchUuid = created.uuid;
        await this.prisma.settlementBatch.update({
          where: { id: batchId },
          data: { tomanBatchUuid, error: null },
        });
      }
      const batchRef = tomanBatchUuid;
      const remoteItems = await this.phase('list_items', () =>
        this.toman.listBatchItems(batchRef),
      );
      const remoteByTracker = new Map(
        remoteItems.map((item) => [item.tracker_id, item]),
      );
      for (const item of batch.items.filter((row) => !row.tomanItemUuid)) {
        const remote = remoteByTracker.get(item.trackerId);
        if (remote?.uuid) {
          await this.prisma.settlementItem.update({
            where: { id: item.id },
            data: {
              tomanItemUuid: remote.uuid,
              status: 'SUBMITTED',
              submittedAt: new Date(),
            },
          });
          tomanLog('settlement.item_submitted', {
            itemId: item.id,
            trackerId: item.trackerId,
            ref: remote.uuid,
            amountToman: item.amount,
          });
        }
      }
      const pending = batch.items.filter(
        (item) => !item.tomanItemUuid && !remoteByTracker.has(item.trackerId),
      );
      for (let offset = 0; offset < pending.length; offset += 1_000) {
        const chunk = pending.slice(offset, offset + 1_000);
        const inputs: TomanTransferItemInput[] = chunk.map((item) => ({
          amount: this.toSafeRial(item.amount),
          ...(sourceIban ? { iban_source: sourceIban } : {}),
          iban_destination: item.destinationIban,
          tracker_id: item.trackerId,
          description: `تسویه صنعت‌پی ${batch.runKey}`,
          reason: 6,
        }));
        const added = await this.phase('add_items', () =>
          this.toman.addItems(batchRef, inputs),
        );
        for (const item of chunk) {
          const remote = added.find((row) => row.tracker_id === item.trackerId);
          if (!remote?.uuid) {
            tomanLog(
              'settlement.phase_failed',
              {
                phase: 'add_items',
                trackerId: item.trackerId,
                reason: 'item_missing_in_response',
              },
              'error',
            );
            throw new Error(
              `مرحلهٔ add_items: تومن حوالهٔ ${item.trackerId} را برنگرداند`,
            );
          }
          await this.prisma.settlementItem.update({
            where: { id: item.id },
            data: {
              tomanItemUuid: remote.uuid,
              status: 'SUBMITTED',
              submittedAt: new Date(),
            },
          });
          tomanLog('settlement.item_submitted', {
            itemId: item.id,
            trackerId: item.trackerId,
            ref: remote.uuid,
            amountToman: item.amount,
          });
        }
      }
      tomanLog('settlement.commit_started', {
        ref: tomanBatchUuid,
        count: batch.itemCount,
        amountToman: batch.totalAmount,
      });
      await this.phase('commit', () => this.toman.commitBatch(batchRef));
      await this.prisma.settlementBatch.update({
        where: { id: batchId },
        data: { status: 'SUBMITTED', submittedAt: new Date(), error: null },
      });
    } catch (error) {
      const phase = (error as { settlementPhase?: string } | null)
        ?.settlementPhase;
      const status = tomanError(error).httpStatus;
      await this.prisma.settlementBatch.update({
        where: { id: batchId },
        data: {
          status: 'FAILED',
          error: phase
            ? `مرحلهٔ ${phase}${status ? ` (HTTP ${status})` : ''}: ${this.message(error)}`
            : this.message(error),
        },
      });
      throw error;
    }
  }

  /** یک مرحله از ارسال دسته به تومن؛ نام مرحله در لاگ و در خطای ذخیره‌شده می‌آید. */
  private async phase<T>(name: string, work: () => Promise<T>): Promise<T> {
    try {
      return await withTomanTrace({ phase: name }, () =>
        tomanOperation(`settlement.phase.${name}`, {}, work),
      );
    } catch (error) {
      // the original error is rethrown (its HTTP type reaches the admin as before);
      // only the stored batch error names the phase
      if (error && typeof error === 'object')
        Object.assign(error, { settlementPhase: name });
      throw error;
    }
  }

  private async refreshBatchStatus(batchId: string) {
    const items = await this.prisma.settlementItem.findMany({
      where: { batchId },
    });
    const succeeded = items.filter(
      (item) => item.status === 'SUCCEEDED',
    ).length;
    const failed = items.filter((item) => item.status === 'FAILED').length;
    const complete = succeeded + failed === items.length;
    await this.prisma.settlementBatch.update({
      where: { id: batchId },
      data: {
        status: complete
          ? failed === 0
            ? 'COMPLETED'
            : succeeded === 0
              ? 'FAILED'
              : 'PARTIAL_FAILED'
          : 'PROCESSING',
        completedAt: complete ? new Date() : null,
      },
    });
  }

  /** مبالغ سامانه ریال‌اند؛ فقط بازهٔ امن عدد JS بررسی می‌شود */
  private toSafeRial(rial: bigint): number {
    if (rial <= 0n || rial > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('مبلغ تسویه خارج از بازهٔ امن عددی است');
    }
    return Number(rial);
  }

  private validIban(value?: string | null): string | null {
    const normalized = value?.replace(/\s/g, '').toUpperCase();
    return normalized && /^IR\d{24}$/.test(normalized) ? normalized : null;
  }

  private enabled() {
    return process.env.TOMAN_SETTLEMENTS_ENABLED?.toLowerCase() === 'true';
  }

  private tehranDateKey() {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: IRAN_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts();
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((part) => part.type === type)?.value;
    return `${value('year')}-${value('month')}-${value('day')}`;
  }

  private tehranWeekday(): number {
    const label = new Intl.DateTimeFormat('en-US', {
      timeZone: IRAN_TIME_ZONE,
      weekday: 'short',
    }).format(new Date());
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(label);
  }

  private serialize<T>(value: T): T {
    return JSON.parse(
      JSON.stringify(value, (_key, item) =>
        typeof item === 'bigint' ? Number(item) : item,
      ),
    ) as T;
  }

  private message(error: unknown) {
    return error instanceof Error
      ? error.message.slice(0, 2_000)
      : String(error).slice(0, 2_000);
  }
}

export interface SettlementItemQuery {
  q?: string;
  status?: string;
  beneficiaryType?: string;
  /** روز تقویمی `YYYY-MM-DD` به وقت تهران */
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

/** شروع یک روز تقویمی به وقت تهران — ایران از ۱۴۰۱ ساعت تابستانی ندارد */
function tehranDayStart(day: string): Date {
  return new Date(`${day}T00:00:00+03:30`);
}

export function settlementItemWhere(
  query: SettlementItemQuery,
): Prisma.SettlementItemWhereInput {
  const text = query.q?.trim();
  const createdAt: Prisma.DateTimeFilter = {};
  if (query.from) createdAt.gte = tehranDayStart(query.from);
  if (query.to)
    createdAt.lt = new Date(tehranDayStart(query.to).getTime() + 86_400_000);
  return {
    ...(query.status
      ? {
          status:
            query.status as Prisma.EnumSettlementItemStatusFilter['equals'],
        }
      : {}),
    ...(query.beneficiaryType
      ? {
          beneficiaryType:
            query.beneficiaryType as Prisma.EnumSettlementBeneficiaryTypeFilter['equals'],
        }
      : {}),
    ...(query.from || query.to ? { createdAt } : {}),
    ...(text
      ? {
          OR: [
            { beneficiaryName: { contains: text, mode: 'insensitive' } },
            { followUpCode: { contains: text } },
            { trackerId: { contains: text } },
            { batch: { runKey: { contains: text } } },
          ],
        }
      : {}),
  };
}
