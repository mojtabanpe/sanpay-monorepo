import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { CardRefundPreview, CardRefundSummary } from '@sanpay/models';
import { randomUUID } from 'node:crypto';
import {
  GatewayPayment,
  GatewayRefund,
  GatewayRefundStatus,
  Prisma,
} from '../../generated/prisma/client';
import { SmsService } from '../auth/sms.service';
import {
  cardPayoutCreditedBackSms,
  cardPayoutRequestedSms,
  cardPayoutSucceededSms,
  notifyEmployeeSms,
} from '../auth/status-sms';
import { PrismaService } from '../prisma/prisma.service';
import { GatewayRegistry } from './gateways/gateway.registry';
import {
  GatewayRefundResult,
  PaymentGateway,
} from './gateways/payment-gateway';
import { ensurePersonalWallet } from './personal-wallet';
import { bankFee, gatewayRef } from './upg.service';

import { tomanLog, tomanOperation, tomanError } from '../toman/toman-log';

/** وضعیت‌هایی که هنوز پیگیری می‌شوند */
const OPEN: GatewayRefundStatus[] = ['SUBMITTING', 'PENDING', 'UNKNOWN'];
/**
 * کمترین مبلغ یک درخواست (ریال) — مگر کل مانده کمتر باشد. هر بازگشت
 * کارمزد تومان دارد؛ بدون کف، چند درخواست چندریالی هزینهٔ واقعی می‌سازد.
 */
const MIN_REFUND = 10_000;
/** بازگشت تازه را cron تا این مدت دست نمی‌زند — درخواست ثبتش هنوز در راه است */
const SUBMIT_GRACE_MS = 60_000;
const POLL_EVERY_MS = 2 * 60_000;
const RECENT = 10;

type PaymentGatewayWithRefund = PaymentGateway &
  Required<Pick<PaymentGateway, 'refund' | 'refundStatus'>>;

/**
 * تقسیم یک مبلغ بین پرداخت‌های کارتی، قدیمی‌ترین اول؛ سهم هر پرداخت حداکثر
 * «مبلغ − بازگشت‌های قبلی». درگاهی که بازگشت جزئی ندارد فقط کل یک پرداخت را
 * برمی‌گرداند. هم پیش‌نمایش و هم ثبت از همین تابع استفاده می‌کنند.
 */
export function splitRefund(
  payments: GatewayPayment[],
  wanted: bigint,
  partialAllowed: (payment: GatewayPayment) => boolean,
): { parts: { payment: GatewayPayment; take: bigint }[]; total: bigint } {
  const parts: { payment: GatewayPayment; take: bigint }[] = [];
  let remaining = wanted;
  for (const payment of payments) {
    if (remaining <= 0n) break;
    const room = payment.amount - payment.refundedAmount;
    if (room <= 0n) continue;
    const take = room < remaining ? room : remaining;
    if (
      !partialAllowed(payment) &&
      take !== payment.amount + (payment.bankFee ?? 0n)
    )
      continue;
    parts.push({ payment, take });
    remaining -= take;
  }
  return { parts, total: wanted - remaining };
}

/**
 * «بازگشت پول» پروفایل: ماندهٔ کیف پول شخصی (پنهان) به همان کارت‌هایی
 * برمی‌گردد که با آن‌ها پرداخت شده بود (docs/upg.md).
 *
 * - مبلغ بین پرداخت‌های VERIFIED کارمند، قدیمی‌ترین اول، پخش می‌شود؛ هر سهم
 *   حداکثر «مبلغ پرداخت − بازگشت‌های قبلی».
 * - کیف پول شخصی همان لحظه کسر می‌شود (`WITHDRAWAL`) و سهم هر پرداخت در
 *   `refundedAmount` رزرو می‌شود، پس دو درخواست هم‌زمان نمی‌توانند بیش از
 *   مانده یا بیش از مبلغ یک پرداخت برگردانند.
 * - بازگشتی که به Failed/Denied برسد، مبلغش به مانده برمی‌گردد (`TOPUP`).
 *   Pending/Unknown تا وضعیت نهایی پیگیری می‌شوند.
 */
@Injectable()
export class CardRefundService {
  private readonly logger = new Logger(CardRefundService.name);
  private polling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateways: GatewayRegistry,
    @Optional() private readonly sms?: SmsService,
  ) {}

  async summary(employeeId: string): Promise<CardRefundSummary> {
    const [personal, payments, refunds] = await Promise.all([
      this.personalWallet(employeeId),
      this.refundablePayments(this.prisma, employeeId),
      this.prisma.gatewayRefund.findMany({
        where: { employeeId },
        include: { gatewayPayment: { select: { maskedCard: true } } },
        orderBy: { createdAt: 'desc' },
        take: RECENT,
      }),
    ]);
    const balance = personal ? personal.cap - personal.spent : 0n;
    const refundable = splitRefund(payments, balance, (payment) =>
      this.partialAllowed(payment),
    ).total;
    return {
      balance: Number(balance),
      refundable: Number(refundable),
      minimum: Math.max(MIN_REFUND, bankFee() + 1),
      refunds: refunds.map((refund) => ({
        id: refund.id,
        amount: Number(refund.amount),
        bankFee: Number(refund.bankFee),
        status: refund.status,
        maskedCard: refund.gatewayPayment.maskedCard,
        createdAt: refund.createdAt.toISOString(),
        completedAt: refund.completedAt?.toISOString() ?? null,
      })),
    };
  }

  /**
   * پیش‌نمایش «واریز کل مبلغ»: چه مبلغی به کدام کارت می‌رود. فقط می‌خواند و
   * چیزی رزرو نمی‌کند — مبلغ نهایی در `request` و در همان تراکنش حساب می‌شود.
   */
  async preview(employeeId: string): Promise<CardRefundPreview> {
    const [personal, payments] = await Promise.all([
      this.personalWallet(employeeId),
      this.refundablePayments(this.prisma, employeeId),
    ]);
    const balance = personal ? personal.cap - personal.spent : 0n;
    const allowed = (payment: GatewayPayment) => this.partialAllowed(payment);
    const gross = splitRefund(payments, balance, allowed).total;
    const fee = BigInt(bankFee());
    const { parts, total } = splitRefund(payments, gross - fee, allowed);
    if (gross > fee && total !== gross - fee)
      throw new BadRequestException('واریز خالص به این کارت امکان‌پذیر نیست');
    const cards = new Map<string, number>();
    for (const { payment, take } of parts) {
      const card = payment.maskedCard ?? '';
      cards.set(card, (cards.get(card) ?? 0) + Number(take));
    }

    return {
      balance: Number(balance),
      amount: Number(gross),
      bankFee: Number(fee),
      netAmount: Number(total),
      cards: [...cards].map(([maskedCard, cardAmount]) => ({
        maskedCard: maskedCard || null,
        amount: cardAmount,
      })),
    };
  }

  /**
   * @param amount ریال، یا `'all'` = کل ماندهٔ قابل بازگشت که **در همین
   * تراکنش** حساب می‌شود (نه عددی که اپ دیده بود).
   */
  async request(
    employeeId: string,
    amount: number | 'all',
    quote: { quotedFee: number; quotedAmount: number },
  ): Promise<CardRefundSummary> {
    if (amount !== 'all' && (!Number.isSafeInteger(amount) || amount <= 0)) {
      throw new BadRequestException('مبلغ بازگشت باید بیشتر از صفر باشد');
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const personal = await ensurePersonalWallet(tx, employeeId);
      const balance = personal.cap - personal.spent;
      const payments = await this.refundablePayments(tx, employeeId);
      const allowed = (payment: GatewayPayment) => this.partialAllowed(payment);

      let wanted: bigint;
      if (amount === 'all') {
        wanted = splitRefund(payments, balance, allowed).total;
        if (wanted <= 0n) {
          throw new BadRequestException(
            balance > 0n
              ? 'این مانده از طریق درگاه قابل واریز به کارت نیست؛ با واحد رفاه تماس بگیرید'
              : 'مانده‌ای برای واریز به کارت ندارید',
          );
        }
      } else {
        wanted = BigInt(amount);
        if (wanted > balance) {
          throw new BadRequestException('مبلغ از ماندهٔ قابل بازگشت بیشتر است');
        }
        if (amount < MIN_REFUND && wanted !== balance) {
          throw new BadRequestException(
            'مبلغ بازگشت دست‌کم ۱۰٬۰۰۰ ریال است، مگر کل مانده کمتر باشد',
          );
        }
      }

      const fee = BigInt(bankFee());
      if (wanted <= fee)
        throw new BadRequestException(
          'مبلغ برداشت باید بیشتر از کارمزد خدمات بانکی باشد',
        );
      if (
        quote.quotedAmount !== Number(wanted) ||
        quote.quotedFee !== Number(fee)
      )
        throw new ConflictException(
          'مبلغ برداشت یا کارمزد تغییر کرده است. پیش‌نمایش را دوباره باز کنید.',
        );
      const net = wanted - fee;
      const split = splitRefund(payments, net, allowed);
      if (
        split.total !== net ||
        splitRefund(payments, wanted, allowed).total !== wanted
      ) {
        throw new BadRequestException(
          'این مبلغ از طریق درگاه قابل بازگشت به کارت نیست؛ با واحد رفاه تماس بگیرید',
        );
      }

      const parts: { payment: GatewayPayment; refund: GatewayRefund }[] = [];
      const payoutId = randomUUID();
      // Cumulative integer rounding allocates exactly one fee across all destinations.
      let paid = 0n;
      for (const { payment, take } of split.parts) {
        const partFee = ((paid + take) * fee) / net - (paid * fee) / net;
        paid += take;
        const reserved = await tx.gatewayPayment.updateMany({
          where: { id: payment.id, refundedAmount: payment.refundedAmount },
          data: { refundedAmount: payment.refundedAmount + take },
        });
        if (reserved.count !== 1) {
          throw new ConflictException(
            'درخواست بازگشت هم‌زمان دیگری در جریان است؛ دوباره تلاش کنید',
          );
        }
        const refund = await tx.gatewayRefund.create({
          data: {
            gatewayPaymentId: payment.id,
            employeeId,
            gateway: payment.gateway,
            amount: take,
            bankFee: partFee,
            payoutId,
            trackerId: randomUUID(),
          },
        });
        await tx.transaction.create({
          data: {
            type: 'WITHDRAWAL',
            amount: take + partFee,
            employeeId,
            allocationId: personal.id,
            gatewayRefundId: refund.id,
            note: 'واریز وجه به کارت بانکی',
          },
        });
        parts.push({ payment, refund });
      }

      // کسر خوش‌بینانه: اگر مانده هم‌زمان عوض شد (خرید یا بازگشت دیگر)، کل تراکنش برمی‌گردد
      const debited = await tx.walletAllocation.updateMany({
        where: { id: personal.id, cap: personal.cap, spent: personal.spent },
        data: { cap: personal.cap - wanted },
      });
      if (debited.count !== 1) {
        throw new ConflictException(
          'مانده هم‌زمان تغییر کرد؛ دوباره تلاش کنید',
        );
      }
      return parts;
    });

    const totalRequested = created.reduce(
      (sum, part) => sum + part.refund.amount,
      0n,
    );
    if (totalRequested > 0n) {
      notifyEmployeeSms(
        this.prisma,
        this.sms,
        employeeId,
        cardPayoutRequestedSms({ amount: totalRequested }),
      );
    }

    for (const { payment, refund } of created) {
      await this.submit(refund, payment).catch((error) =>
        this.logger.error(
          `ثبت بازگشت ${refund.id} شکست خورد — با استعلام پیگیری می‌شود`,
          error instanceof Error ? error.stack : String(error),
        ),
      );
    }
    return this.summary(employeeId);
  }

  // ─── پیگیری ──────────────────────────────────────────────────────────────

  @Interval(60_000)
  async pollRefunds(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const now = Date.now();
      const open = await this.prisma.gatewayRefund.findMany({
        where: {
          status: { in: OPEN },
          createdAt: { lt: new Date(now - SUBMIT_GRACE_MS) },
          OR: [
            { checkedAt: null },
            { checkedAt: { lt: new Date(now - POLL_EVERY_MS) } },
          ],
        },
        include: { gatewayPayment: true },
        orderBy: { createdAt: 'asc' },
        take: 20,
      });
      tomanLog('refund.reconcile_queue', {
        count: open.length,
        source: 'cron',
      });
      for (const refund of open) {
        await this.check(refund, refund.gatewayPayment).catch((error) =>
          this.logger.error(
            `پیگیری بازگشت ${refund.id} شکست خورد`,
            error instanceof Error ? error.stack : String(error),
          ),
        );
      }
    } catch (error) {
      tomanLog(
        'refund.reconcile_scan_failed',
        { ...tomanError(error) },
        'error',
      );
      throw error;
    } finally {
      this.polling = false;
    }
  }

  private async check(
    refund: GatewayRefund,
    payment: GatewayPayment,
  ): Promise<void> {
    return tomanOperation(
      'refund.check',
      {
        refundId: refund.id,
        paymentId: payment.id,
        intentId: payment.intentId,
        trackerId: refund.trackerId,
        ref: refund.ref,
        gateway: refund.gateway,
        amountToman: refund.amount,
      },
      () => this.checkImpl(refund, payment),
    );
  }

  private async checkImpl(
    refund: GatewayRefund,
    payment: GatewayPayment,
  ): Promise<void> {
    await this.prisma.gatewayRefund.update({
      where: { id: refund.id },
      data: { checkedAt: new Date() },
    });
    const gateway = this.refundGateway(refund.gateway);
    if (!gateway) return;
    const result = await gateway.refundStatus(this.ref(refund, payment));

    if (result.state === 'missing') {
      if (refund.status === 'SUBMITTING') {
        // درخواست ثبت هرگز به درگاه نرسید — با همان tracker دوباره؛ اگر رسیده
        // بود، درگاه tracker تکراری را رد می‌کند و دفعهٔ بعد پیدایش می‌کنیم
        return this.submit(refund, payment);
      }
      this.logger.error(
        `بازگشت ${refund.id} (${refund.status}) نزد درگاه پیدا نشد — بررسی دستی`,
      );
      return;
    }
    await this.apply(refund, result);
  }

  private async submit(
    refund: GatewayRefund,
    payment: GatewayPayment,
  ): Promise<void> {
    return tomanOperation(
      'refund.submit',
      {
        refundId: refund.id,
        paymentId: payment.id,
        intentId: payment.intentId,
        trackerId: refund.trackerId,
        ref: refund.ref,
        gateway: refund.gateway,
        amountToman: refund.amount,
      },
      () => this.submitImpl(refund, payment),
    );
  }

  private async submitImpl(
    refund: GatewayRefund,
    payment: GatewayPayment,
  ): Promise<void> {
    const gateway = this.refundGateway(refund.gateway);
    if (!gateway) return;
    let result: GatewayRefundResult;
    try {
      result = await gateway.refund(this.ref(refund, payment));
    } catch (error) {
      result = {
        state: 'unreachable',
        error: error instanceof Error ? error.message : String(error),
      };
    }
    await this.apply(refund, result);
  }

  private async apply(
    refund: GatewayRefund,
    result: GatewayRefundResult,
  ): Promise<void> {
    tomanLog('refund.result', {
      refundId: refund.id,
      trackerId: refund.trackerId,
      paymentId: refund.gatewayPaymentId,
      previousStatus: refund.status,
      status: result.state,
      ref: result.ref,
    });
    const raw = json(result.raw);
    switch (result.state) {
      case 'succeeded': {
        const updated = await this.prisma.gatewayRefund.updateMany({
          where: { id: refund.id, status: { in: OPEN } },
          data: {
            status: 'SUCCEEDED',
            ref: result.ref ?? refund.ref,
            raw,
            error: null,
            completedAt: new Date(),
          },
        });
        if (updated.count === 1) {
          notifyEmployeeSms(
            this.prisma,
            this.sms,
            refund.employeeId,
            cardPayoutSucceededSms({ amount: refund.amount }),
          );
        }
        return;
      }
      case 'pending':
        await this.prisma.gatewayRefund.updateMany({
          where: { id: refund.id, status: { in: OPEN } },
          data: {
            status: result.unknown ? 'UNKNOWN' : 'PENDING',
            ref: result.ref ?? refund.ref,
            raw,
          },
        });
        return;
      case 'failed':
      case 'denied': {
        const done = await this.creditBack(
          refund,
          result.state === 'denied' ? 'DENIED' : 'FAILED',
          result.error ?? 'بازگشت به کارت انجام نشد',
          result.ref ?? refund.ref,
          raw,
        );
        if (done) {
          notifyEmployeeSms(
            this.prisma,
            this.sms,
            refund.employeeId,
            cardPayoutCreditedBackSms({
              amount: refund.amount + (refund.bankFee ?? 0n),
            }),
          );
        }
        return;
      }
      // unreachable / missing: وضعیت عوض نمی‌شود، استعلام بعدی
      default:
        if (result.error) {
          await this.prisma.gatewayRefund.updateMany({
            where: { id: refund.id, status: { in: OPEN } },
            data: { error: result.error },
          });
        }
    }
  }

  /**
   * پولی به کارت نرفت: سهم رزروشدهٔ پرداخت آزاد و مبلغ به مانده برمی‌گردد
   * (`cap += amount` + تراکنش `TOPUP`). **تنها جای این پول** — cron، پاسخ
   * درگاه و تصمیم دستی داشبورد همه از همین می‌گذرند. ادعای وضعیت شرطی است،
   * پس دو مسیر هم‌زمان دوبار برنمی‌گردانند. با `tx` داخل تراکنش فراخواننده
   * اجرا می‌شود (یادداشت حسابرسی داشبورد در همان تراکنش).
   *
   * @returns `false` اگر بازگشت دیگر باز نبود
   */
  private async creditBack(
    refund: GatewayRefund,
    status: 'FAILED' | 'DENIED',
    error: string,
    ref: string | null,
    raw: Prisma.InputJsonValue | undefined,
    tx?: Prisma.TransactionClient,
  ): Promise<boolean> {
    const run = async (db: Prisma.TransactionClient): Promise<boolean> => {
      const claimed = await db.gatewayRefund.updateMany({
        where: { id: refund.id, status: { in: OPEN } },
        data: { status, error, ref, raw, completedAt: new Date() },
      });
      if (claimed.count !== 1) return false;

      await db.gatewayPayment.update({
        where: { id: refund.gatewayPaymentId },
        data: { refundedAmount: { decrement: refund.amount } },
      });
      const personal = await ensurePersonalWallet(db, refund.employeeId);
      await db.walletAllocation.update({
        where: { id: personal.id },
        data: { cap: { increment: refund.amount + (refund.bankFee ?? 0n) } },
      });
      await db.transaction.create({
        data: {
          type: 'TOPUP',
          amount: refund.amount + (refund.bankFee ?? 0n),
          employeeId: refund.employeeId,
          allocationId: personal.id,
          gatewayRefundId: refund.id,
          note: 'واریز به کارت انجام نشد؛ مبلغ به کیف پول شخصی شما برگشت',
        },
      });
      return true;
    };
    const done = tx ? await run(tx) : await this.prisma.$transaction(run);
    if (done) this.logger.warn(`بازگشت ${refund.id} ${status}: ${error}`);
    return done;
  }

  // ─── بررسی دستی (داشبورد) ─────────────────────────────────────────────────

  /**
   * تصمیم دستی مدیر روی بازگشتی که خودکار نهایی نمی‌شود (UNKNOWN یا
   * SUBMITTING/PENDING گیرکرده):
   * - `succeeded`: پول به کارت رسید — مانده قبلاً هنگام درخواست کسر شده بود،
   *   پس پولی جابه‌جا نمی‌شود.
   * - `failed`: پولی به کارت نرفت — `creditBack`، مبلغ به مانده برمی‌گردد و
   *   پرداختش از تقسیم‌های بعدی کنار می‌رود.
   *
   * `audit` در همان تراکنش DB نوشته می‌شود.
   */
  async resolveManually(
    refundId: string,
    outcome: 'succeeded' | 'failed',
    note: string,
    audit: (
      tx: Prisma.TransactionClient,
      refund: GatewayRefund,
    ) => Promise<unknown>,
  ): Promise<void> {
    const refund = await this.prisma.gatewayRefund.findUnique({
      where: { id: refundId },
    });
    if (!refund) throw new NotFoundException('بازگشت پیدا نشد');
    if (!OPEN.includes(refund.status)) {
      throw new ConflictException('این بازگشت قبلاً نهایی شده است');
    }

    const done = await this.prisma.$transaction(async (tx) => {
      const changed =
        outcome === 'failed'
          ? await this.creditBack(
              refund,
              'FAILED',
              `بررسی دستی: ${note}`,
              refund.ref,
              undefined,
              tx,
            )
          : (
              await tx.gatewayRefund.updateMany({
                where: { id: refund.id, status: { in: OPEN } },
                data: { status: 'SUCCEEDED', completedAt: new Date() },
              })
            ).count === 1;
      if (!changed) return false;
      await audit(tx, refund);
      return true;
    });
    if (!done) {
      throw new ConflictException(
        'وضعیت بازگشت هم‌زمان تغییر کرد؛ صفحه را تازه کنید',
      );
    }
    tomanLog('refund.manual_resolved', {
      refundId: refund.id,
      paymentId: refund.gatewayPaymentId,
      trackerId: refund.trackerId,
      status: outcome,
    });
    notifyEmployeeSms(
      this.prisma,
      this.sms,
      refund.employeeId,
      outcome === 'succeeded'
        ? cardPayoutSucceededSms({ amount: refund.amount })
        : cardPayoutCreditedBackSms({
            amount: refund.amount + (refund.bankFee ?? 0n),
          }),
    );
  }

  /** وضعیت فعلی یک بازگشت نزد درگاه (با tracker) — چیزی را تغییر نمی‌دهد */
  async inquire(refundId: string): Promise<GatewayRefundResult> {
    const refund = await this.prisma.gatewayRefund.findUnique({
      where: { id: refundId },
      include: { gatewayPayment: true },
    });
    if (!refund) throw new NotFoundException('بازگشت پیدا نشد');
    const gateway = this.refundGateway(refund.gateway);
    if (!gateway) {
      throw new BadRequestException('این درگاه استعلام بازگشت ندارد');
    }
    return gateway.refundStatus(this.ref(refund, refund.gatewayPayment));
  }

  // ─── کمکی‌ها ─────────────────────────────────────────────────────────────

  private personalWallet(employeeId: string) {
    return this.prisma.walletAllocation.findFirst({
      where: { employeeId, definition: { kind: 'PERSONAL' } },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * پرداخت‌های تأییدشده با جای بازگشت، روی درگاه‌هایی که refund دارند —
   * قدیمی‌ترین اول. پرداختی که بازگشتش یک‌بار FAILED شد (مثلاً کارت باطل
   * شده) کنار می‌رود؛ وگرنه هر تلاش بعدی دوباره اول سراغ همان می‌رفت و
   * هرگز به پرداخت‌های دیگر نمی‌رسید. DENIED (خالی بودن کیف پول بازگشت ما)
   * گذراست و پرداخت را کنار نمی‌گذارد.
   */
  private async refundablePayments(
    db: Prisma.TransactionClient,
    employeeId: string,
  ): Promise<GatewayPayment[]> {
    const keys = this.gateways
      .all()
      .filter((gateway) => this.refundGateway(gateway.key))
      .map((gateway) => gateway.key);
    const payments = await db.gatewayPayment.findMany({
      where: {
        employeeId,
        status: 'VERIFIED',
        gateway: { in: keys },
        refunds: { none: { status: 'FAILED' } },
      },
      orderBy: [{ verifiedAt: 'asc' }, { createdAt: 'asc' }],
    });
    return payments.filter(
      (payment) => payment.amount > payment.refundedAmount,
    );
  }

  private partialAllowed(payment: GatewayPayment): boolean {
    return !!this.gateways.get(payment.gateway)?.capabilities.partialRefund;
  }

  private refundGateway(key: string): PaymentGatewayWithRefund | null {
    const gateway = this.gateways.get(key);
    return gateway?.capabilities.refund &&
      gateway.refund &&
      gateway.refundStatus
      ? (gateway as PaymentGatewayWithRefund)
      : null;
  }

  private ref(refund: GatewayRefund, payment: GatewayPayment) {
    return {
      payment: gatewayRef(payment),
      trackerId: refund.trackerId,
      ref: refund.ref,
      amountRial: Number(refund.amount),
    };
  }
}

function json(value: unknown): Prisma.InputJsonValue | undefined {
  return value === undefined || value === null
    ? undefined
    : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue);
}
