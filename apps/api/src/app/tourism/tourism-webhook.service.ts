import { tourismSms } from '../auth/tourism-sms';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { HotelBooking } from '../../generated/prisma/client';
import { SmsService } from '../auth/sms.service';
import { notifyEmployeeSms } from '../auth/status-sms';
import { PrismaService } from '../prisma/prisma.service';
import { UpgService } from '../upg/upg.service';
import { Tx } from '../upg/upg.types';
import { providerRial } from './providers/money';
import { sanitizeEmployeeStatusNote } from './providers/provider-id';
import {
  GdsReserveReport,
  GdsWebhookEventPayload,
} from './providers/hotelyar/gds.types';
import {
  CANCEL_ACTIONS,
  HotelyarCancelDecision,
  ProviderIdentityMismatch,
  assertProviderIdentity,
  decideCancellation,
} from './providers/hotelyar/hotelyar-cancel';

/** اکشنی که نمی‌شناسیم — ۲۰۰ می‌گیرد ولی پردازش‌شده علامت نمی‌خورد */
export class UnhandledWebhookAction extends Error {
  constructor(readonly action: string) {
    super(`اکشن ناشناختهٔ webhook: ${action}`);
  }
}

/** نتیجه‌ای که به هتل‌یار برمی‌گردانیم — فقط برای لاگ خودشان */
export interface WebhookResult {
  received: true;
  status: 'processed' | 'duplicate' | 'unmatched' | 'unhandled' | 'mismatch';
}

/**
 * پردازش رویدادهای webhook هتل‌یار (بخش ۱۴ داکیومنت v6.3).
 *
 * سه نکته که شکل این کلاس را تعیین کرده‌اند:
 *
 * ۱. **idempotency**: هتل‌یار در صورت نگرفتن ۲۰۰ همان رویداد را دوباره
 *    می‌فرستد. هر رویداد با کلید یکتای (action, reservationId, changeId) ثبت
 *    می‌شود و فقط رویدادی که قبلاً **با موفقیت** پردازش شده دوباره اجرا
 *    نمی‌شود؛ رویدادِ ناموفق عمداً دوباره پردازش می‌شود.
 * ۲. **برگشت اعتبار**: رد یا کنسل‌شدن رزرو باید اعتبار کارمند را برگرداند،
 *    وگرنه پولی سوخته که هیچ اقامتی پشتش نیست. برگشت فقط یک‌بار انجام
 *    می‌شود (`refundedAmount` نگهبان آن است).
 * ۳. **رویداد بی‌صاحب**: اگر رزرو متناظر پیدا نشد، رویداد را دور نمی‌ریزیم —
 *    خام ذخیره می‌شود تا دستی بررسی شود، و ۲۰۰ می‌گیرد تا هتل‌یار تا ابد
 *    دوباره نفرستد.
 */
@Injectable()
export class TourismWebhookService {
  private readonly logger = new Logger(TourismWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly upg: UpgService,
    @Optional() private readonly sms?: SmsService,
  ) {}

  async handle(payload: GdsWebhookEventPayload): Promise<WebhookResult> {
    const action = payload?.action;
    const reservationId = String(payload?.detail?.reservationId ?? '');
    if (!action || !reservationId) {
      throw new BadRequestException('action یا reservationId ندارد');
    }
    const changeId = String(payload.detail.changeId ?? '');

    const existing = await this.prisma.gdsWebhookEvent.findUnique({
      where: {
        action_reservationId_changeId: { action, reservationId, changeId },
      },
    });
    if (existing?.processedAt) {
      return { received: true, status: 'duplicate' };
    }

    const booking = await this.findBooking(
      reservationId,
      payload.detail.report,
    );

    const event =
      existing ??
      (await this.prisma.gdsWebhookEvent.create({
        data: {
          action,
          reservationId,
          changeId,
          payload: payload as object,
          bookingId: booking?.id ?? null,
        },
      }));

    if (!booking) {
      this.logger.warn(
        `رویداد ${action} برای رزرو ${reservationId} رزرو متناظری ندارد — فقط ذخیره شد`,
      );
      await this.prisma.gdsWebhookEvent.update({
        where: { id: event.id },
        data: { error: 'رزرو متناظر پیدا نشد' },
      });
      return { received: true, status: 'unmatched' };
    }

    try {
      await this.apply(action, reservationId, payload, booking);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        error instanceof UnhandledWebhookAction ||
        error instanceof ProviderIdentityMismatch
      ) {
        this.logger.warn(
          `${message} — رزرو ${reservationId}؛ ذخیره شد برای بررسی`,
        );
        await this.prisma.gdsWebhookEvent.update({
          where: { id: event.id },
          data: { error: message, bookingId: booking.id },
        });
        return {
          received: true,
          status:
            error instanceof ProviderIdentityMismatch
              ? 'mismatch'
              : 'unhandled',
        };
      }
      this.logger.error(
        `پردازش رویداد ${action} رزرو ${reservationId} شکست خورد: ${message}`,
      );
      await this.prisma.gdsWebhookEvent.update({
        where: { id: event.id },
        data: { error: message, bookingId: booking.id },
      });
      // پرتاب دوباره تا هتل‌یار ۲۰۰ نگیرد و رویداد را دوباره بفرستد
      throw error;
    }

    await this.prisma.gdsWebhookEvent.update({
      where: { id: event.id },
      data: { processedAt: new Date(), error: null, bookingId: booking.id },
    });
    return { received: true, status: 'processed' };
  }

  async confirmPending(
    booking: HotelBooking,
    report?: GdsReserveReport,
  ): Promise<boolean> {
    const updated = await this.prisma.hotelBooking.updateMany({
      where: {
        id: booking.id,
        status: 'PENDING',
        refundedAmount: null,
        refundReviewRequired: false,
        provider: booking.provider,
        amount: booking.amount,
        providerReserveId: booking.providerReserveId,
      },
      data: {
        status: 'CONFIRMED',
        payable: hotelPrice(report) ?? booking.payable,
        statusNote: null,
      },
    });
    if (updated.count === 1) {
      notifyEmployeeSms(
        this.prisma,
        this.sms,
        booking.employeeId,
        tourismSms('HOTEL_CONFIRMED', booking.referenceNo),
      );
    }
    return updated.count === 1;
  }

  private async apply(
    action: string,
    reservationId: string,
    payload: GdsWebhookEventPayload,
    booking: HotelBooking,
  ): Promise<void> {
    const report = payload.detail.report;
    // تطبیق قطعی پیش از هر تغییر (مالی یا وضعیت) برای همهٔ اکشن‌ها
    assertProviderIdentity(booking, reservationId, report);
    const evidence = { reservationId, report };

    if (CANCEL_ACTIONS.has(action.toLowerCase())) {
      const decision = decideCancellation(report, booking.amount, true);
      await this.applyProviderCancel(
        booking,
        decision.kind === 'none'
          ? { kind: 'review', reason: 'لغو از سمت هتل — نیازمند بررسی' }
          : decision,
        `webhook:${action}`,
        evidence,
      );
      return;
    }

    switch (action) {
      case 'reserve': {
        // رزرو آفلاین تأیید شد. اگر قبلاً کنسل/رد شده، تأیید دیرهنگام را
        // نمی‌پذیریم — وضعیت نهایی و برگشت اعتبار نباید عقب‌گرد کند.
        if (booking.status === 'REJECTED' || booking.status === 'CANCELED') {
          this.logger.warn(
            `تأیید دیرهنگام برای رزرو ${booking.referenceNo} نادیده گرفته شد (وضعیت ${booking.status})`,
          );
          return;
        }
        // گزارشِ همراه «reserve» ممکن است خودش لغو را نشان دهد
        const decision = decideCancellation(report, booking.amount);
        if (decision.kind !== 'none') {
          await this.applyProviderCancel(
            booking,
            decision,
            'webhook:reserve',
            evidence,
          );
          return;
        }
        await this.confirmPending(booking, report);
        return;
      }

      case 'reserve_reject': {
        // رد قبل از اقامت: جریمه‌ای در کار نیست، کل مبلغ برمی‌گردد
        await this.applyProviderCancel(
          booking,
          {
            kind: 'refund',
            refund: booking.amount,
            reason: payload.detail.message ?? 'هتل ظرفیت کافی نداشت',
          },
          'webhook:reserve_reject',
          evidence,
          'REJECTED',
        );
        return;
      }

      case 'change': {
        const decision = decideCancellation(report, booking.amount);
        if (decision.kind === 'none') {
          // تغییری غیر از کنسلی (مثلاً جابه‌جایی اتاق) — فقط بدهی به هتل‌یار
          // به‌روز می‌شود؛ مبلغ کارمند بدون تصمیم انسانی دست نمی‌خورد.
          await this.prisma.hotelBooking.update({
            where: { id: booking.id },
            data: {
              payable: hotelPrice(report) ?? booking.payable,
              statusNote: 'رزرو از سمت هتل تغییر کرد',
            },
          });
          return;
        }
        await this.applyProviderCancel(
          booking,
          decision,
          'webhook:change',
          evidence,
        );
        return;
      }

      default:
        // عمداً «پردازش‌شده» علامت نمی‌خورد: رویداد با خطا می‌ماند تا دیده شود
        // و همگام‌سازی دوره‌ای وضعیت واقعی رزرو را از report بخواند.
        throw new UnhandledWebhookAction(action);
    }
  }

  /**
   * اعمال لغو/رد از سمت تأمین‌کننده — مشترک webhook و همگام‌سازی دوره‌ای.
   *
   * ایمنی پول:
   * - **ادعای اتمی**: داخل همان تراکنش DB، اول با `updateMany` شرطی
   *   (`refundedAmount IS NULL` و وضعیت غیرپایانی) رزرو را «می‌گیریم». در
   *   PostgreSQL قفل سطر تا پایان تراکنش می‌ماند و تراکنش هم‌زمانِ دوم بعد از
   *   آزادشدن قفل شرط را دوباره می‌سنجد و صفر سطر می‌گیرد؛ پس برگشت مضاعف —
   *   چه از دو webhook هم‌زمان، چه webhook + همگام‌سازی — ممکن نیست.
   * - `review`: وضعیت «لغو شده» ولی هیچ اعتباری برنمی‌گردد،
   *   `refundReviewRequired` روشن می‌شود و رزرو از تسویه بیرون می‌ماند.
   *
   * - **تطبیق قطعی**: پیش از هر اثری، شناسهٔ هتل‌یار و گزارش باید قطعاً مال
   *   همین رزرو باشند (`assertProviderIdentity`)؛ وگرنه خطا و هیچ تغییری.
   *
   * @returns true اگر همین فراخوانی رزرو را تغییر داد
   */
  async applyProviderCancel(
    booking: HotelBooking,
    decision: Exclude<HotelyarCancelDecision, { kind: 'none' }>,
    source: string,
    evidence: { reservationId: string; report?: GdsReserveReport | null },
    status: 'REJECTED' | 'CANCELED' = 'CANCELED',
    /** پنل ادمین: مبلغی که ادمین دید و تأیید کرد؛ اختلاف = برگشت کل تراکنش */
    expectedRefund?: bigint,
    requestApproval?: { id: string; adminId: string },
  ): Promise<boolean> {
    assertProviderIdentity(booking, evidence.reservationId, evidence.report);
    if (booking.status === 'CANCEL_REQUESTED' && !requestApproval) {
      return false;
    }
    if (
      requestApproval &&
      (decision.kind !== 'refund' || expectedRefund === undefined)
    ) {
      throw new BadRequestException(
        'تأیید درخواست به مبلغ قطعی هتل‌یار نیاز دارد',
      );
    }
    // رزروی که هرگز پولش کسر نشده چیزی برای برگشت ندارد: رزروهای قبل از UPG
    // با transactionId، و رزروهای UPG از وقتی از AWAITING_PAYMENT بیرون آمده‌اند
    const paid =
      booking.transactionId !== null ||
      (booking.intentId !== null && booking.status !== 'AWAITING_PAYMENT');

    return this.prisma
      .$transaction(async (tx) => {
        const claimed = await tx.hotelBooking.updateMany({
          where: {
            id: booking.id,
            refundedAmount: null,
            ...(booking.provider === 'eg' && {
              provider: 'eg',
              providerReserveId: evidence.reservationId,
              amount: booking.amount,
              refundReviewRequired: false,
            }),
            status: requestApproval
              ? 'CANCEL_REQUESTED'
              : status === 'REJECTED'
                ? 'PENDING'
                : { notIn: ['REJECTED', 'CANCELED', 'CANCEL_REQUESTED'] },
            ...(requestApproval && {
              provider: 'hy',
              providerReserveId: evidence.reservationId,
              employeeId: booking.employeeId,
              refundReviewRequired: false,
              settledAt: null,
              cancelRequests: {
                some: {
                  id: requestApproval.id,
                  employeeId: booking.employeeId,
                  status: 'PENDING',
                },
              },
            }),
          },
          data: { refundedAmount: 0n },
        });
        if (claimed.count === 0) {
          this.logger.warn(
            `لغو رزرو ${booking.referenceNo} از ${source} تکراری بود — بدون تغییر`,
          );
          return false;
        }

        if (decision.kind === 'review') {
          await tx.hotelBooking.update({
            where: { id: booking.id },
            data: {
              status,
              canceledAt: new Date(),
              statusNote: decision.reason,
              refundedAmount: null,
              refundReviewRequired: true,
            },
          });
          this.logger.warn(
            `رزرو ${booking.referenceNo} از ${source} لغو شد ولی مبلغ برگشتی نامعلوم است — منتظر بررسی`,
          );
          return true;
        }

        const refund = paid ? clamp(decision.refund, booking.amount) : 0n;
        const cleanReason =
          sanitizeEmployeeStatusNote(decision.reason) ?? decision.reason;
        const description = `${cleanReason} — رزرو هتل ${booking.hotelName}، پیگیری ${booking.referenceNo}`;
        const refunded = await this.creditBack(
          tx,
          booking,
          refund,
          description,
        );
        assertExpected(refunded, expectedRefund);

        await tx.hotelBooking.update({
          where: { id: booking.id },
          data: {
            status,
            canceledAt: new Date(),
            statusNote: cleanReason,
            // بدهی به هتل‌یار بابت رزرو ناموفق، جریمهٔ کنسلی است نه کل مبلغ
            payable: booking.amount - clamp(decision.refund, booking.amount),
            refundedAmount: refunded,
            refundReviewRequired: false,
          },
        });
        if (requestApproval) {
          const closed = await tx.hotelCancelRequest.updateMany({
            where: {
              id: requestApproval.id,
              bookingId: booking.id,
              employeeId: booking.employeeId,
              status: 'PENDING',
            },
            data: {
              status: 'APPROVED',
              refundAmount: refunded,
              note: cleanReason,
              decidedById: requestApproval.adminId,
              decidedAt: new Date(),
            },
          });
          if (closed.count !== 1) {
            throw new BadRequestException(
              'درخواست کنسلی قبلاً تعیین تکلیف شده',
            );
          }
        }
        return { applied: true as const, refunded };
      })
      .then((res) => {
        if (typeof res === 'boolean') return res;
        if (res.applied) {
          notifyEmployeeSms(
            this.prisma,
            this.sms,
            booking.employeeId,
            tourismSms(
              status === 'REJECTED' ? 'HOTEL_REJECTED' : 'HOTEL_CANCELED',
              booking.referenceNo,
              res.refunded,
            ),
          );
        }
        return res.applied;
      });
  }

  /**
   * کنسلیِ درخواست‌شده از سمت کارمند، بعد از اینکه پشتیبانی تأیید
   * تأمین‌کننده را گرفت. همان نگهبان اتمی `applyProviderCancel`: رزرو فقط
   * از `CANCEL_REQUESTED` و با `refundedAmount IS NULL` گرفته می‌شود، پس
   * برگشت مضاعف (دو کلیک، یا webhook هم‌زمان) ممکن نیست. `afterRefund` در
   * همان تراکنش اجرا می‌شود تا درخواست و رزرو با هم بسته شوند.
   *
   * @returns مبلغی که واقعاً به منابع پرداخت برگشت
   */
  async cancelRequested(
    bookingId: string,
    refund: bigint,
    note: string,
    afterRefund: (tx: Tx, refunded: bigint) => Promise<void>,
  ): Promise<bigint> {
    return this.prisma
      .$transaction(async (tx) => {
        const booking = await tx.hotelBooking.findUniqueOrThrow({
          where: { id: bookingId },
        });
        if (booking.provider === 'hy') {
          throw new BadRequestException(
            'استرداد هتل‌یار فقط از پنل استعلام و استرداد انجام می‌شود',
          );
        }
        if (refund < 0n || refund > booking.amount) {
          throw new BadRequestException('مبلغ برگشتی خارج از مبلغ رزرو است');
        }
        const claimed = await tx.hotelBooking.updateMany({
          where: {
            id: bookingId,
            status: 'CANCEL_REQUESTED',
            refundedAmount: null,
            ...(booking.provider === 'eg' && {
              providerReserveId: booking.providerReserveId,
              amount: booking.amount,
              settledAt: null,
              refundReviewRequired: false,
            }),
          },
          data: { refundedAmount: 0n },
        });
        if (claimed.count === 0) {
          throw new BadRequestException(
            'این رزرو در انتظار کنسلی نیست یا قبلاً تعیین تکلیف شده',
          );
        }
        const cleanNote = sanitizeEmployeeStatusNote(note) ?? '';
        const description = `${cleanNote} — رزرو هتل ${booking.hotelName}، پیگیری ${booking.referenceNo}`;
        const refunded = await this.creditBack(
          tx,
          booking,
          refund,
          description,
        );
        await tx.hotelBooking.update({
          where: { id: bookingId },
          data: {
            status: 'CANCELED',
            canceledAt: new Date(),
            statusNote: cleanNote,
            // جریمهٔ کنسلی بدهی ما به تأمین‌کننده است، نه کل مبلغ
            payable: booking.amount - refund,
            refundedAmount: refunded,
            refundReviewRequired: false,
          },
        });
        await afterRefund(tx, refunded);
        return {
          refunded,
          employeeId: booking.employeeId,
          hotelName: booking.hotelName,
          referenceNo: booking.referenceNo,
        };
      })
      .then((res) => {
        notifyEmployeeSms(
          this.prisma,
          this.sms,
          res.employeeId,
          tourismSms('HOTEL_CANCELED', res.referenceNo, res.refunded),
        );
        return res.refunded;
      });
  }

  /**
   * بازیابی دستی رزروی که `refundReviewRequired` دارد، با مبلغی که انسان
   * از روی گزارش هتل‌یار تأیید کرده. همان نگهبان اتمی را دارد.
   */
  async resolveReview(
    bookingId: string,
    refund: bigint,
    note: string,
    /** پنل ادمین: مبلغی که ادمین دید و تأیید کرد؛ اختلاف = برگشت کل تراکنش */
    expectedRefund?: bigint,
  ): Promise<bigint> {
    return this.prisma.$transaction(async (tx) => {
      const booking = await tx.hotelBooking.findUniqueOrThrow({
        where: { id: bookingId },
      });
      if (booking.provider === 'hy' && expectedRefund === undefined) {
        throw new BadRequestException(
          'برای هتل‌یار از پنل استعلام و استرداد استفاده کنید',
        );
      }
      if (refund < 0n || refund > booking.amount) {
        throw new BadRequestException('مبلغ برگشتی خارج از مبلغ رزرو است');
      }
      const claimed = await tx.hotelBooking.updateMany({
        where: {
          id: bookingId,
          refundReviewRequired: true,
          refundedAmount: null,
        },
        data: { refundedAmount: 0n },
      });
      if (claimed.count === 0) {
        throw new BadRequestException(
          'این رزرو منتظر بررسی نیست یا قبلاً تعیین تکلیف شده',
        );
      }
      const description = `${note} — رزرو هتل ${booking.hotelName}، پیگیری ${booking.referenceNo}`;
      const refunded = await this.creditBack(tx, booking, refund, description);
      assertExpected(refunded, expectedRefund);
      await tx.hotelBooking.update({
        where: { id: bookingId },
        data: {
          payable: booking.amount - refund,
          refundedAmount: refunded,
          refundReviewRequired: false,
          statusNote: note,
        },
      });
      return refunded;
    });
  }

  /**
   * برگشت پول به همان منابعی که پرداخت شده. UPG: سهم هر کیف پول رفاهی به
   * همان کیف و سهم درگاه به کیف پول شخصی (نقدی)؛ سقف هر منبع، خالصِ پرداخت
   * همان منبع در همین intent است، پس هرگز بیش از پرداختی برنمی‌گردد.
   */
  private async creditBack(
    tx: Tx,
    booking: HotelBooking,
    refund: bigint,
    description: string,
  ): Promise<bigint> {
    if (refund <= 0n) {
      return 0n;
    }
    if (booking.intentId) {
      return this.upg.refund(booking.intentId, refund, description, tx);
    }
    if (booking.transactionId && booking.allocationId) {
      // رزروهای قبل از UPG
      const allocation = await tx.walletAllocation.findUniqueOrThrow({
        where: { id: booking.allocationId },
      });
      // spent هرگز نباید منفی شود؛ اگر شد یعنی جای دیگری حساب خراب است
      const back = refund > allocation.spent ? allocation.spent : refund;
      if (back <= 0n) {
        return 0n;
      }
      await tx.walletAllocation.update({
        where: { id: allocation.id },
        data: { spent: { decrement: back } },
      });
      await tx.transaction.create({
        data: {
          type: 'REFUND',
          amount: back,
          employeeId: booking.employeeId,
          allocationId: allocation.id,
          note: description,
        },
      });
      return back;
    }
    return 0n;
  }

  /**
   * تطبیق رویداد با رزرو ما: اول شناسهٔ هتل‌یار، بعد `externalId` که همان
   * شمارهٔ پیگیری خودمان است — رزروی که ثبتش نیمه‌کاره مانده providerReserveId ندارد.
   */
  private async findBooking(
    reservationId: string,
    report: GdsReserveReport | undefined,
  ): Promise<HotelBooking | null> {
    const byReserveId = await this.prisma.hotelBooking.findFirst({
      where: { provider: 'hy', providerReserveId: reservationId },
      orderBy: { createdAt: 'desc' },
    });
    if (byReserveId) {
      return byReserveId;
    }
    const referenceNo = report?.externalId;
    if (!referenceNo) {
      return null;
    }
    const candidate = await this.prisma.hotelBooking.findUnique({
      where: { referenceNo },
    });
    return candidate?.provider === 'hy' ? candidate : null;
  }
}

function hotelPrice(report: GdsReserveReport | undefined): bigint | null {
  const value = report?.currentReserve?.detail?.price?.totalHotelPrice;
  return typeof value === 'number' ? BigInt(providerRial(value)) : null;
}

function clamp(value: bigint, max: bigint): bigint {
  if (value < 0n) {
    return 0n;
  }
  return value > max ? max : value;
}

/**
 * مبلغ واقعاً برگشتی باید همان باشد که ادمین در پیش‌نمایش تأیید کرد. خطا داخل
 * `$transaction` همهٔ نوشتن‌ها (ادعا، کسر spent، تراکنش‌های REFUND) را برمی‌گرداند.
 */
function assertExpected(refunded: bigint, expected: bigint | undefined): void {
  if (expected !== undefined && refunded !== expected) {
    throw new ConflictException(
      `مبلغ برگشتی (${refunded}) با پیش‌نمایش تأییدشده (${expected}) نمی‌خواند — هیچ پولی جابه‌جا نشد`,
    );
  }
}
