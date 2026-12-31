import { egLive, matchesEg } from './eg-reservation';
import { hotelyarEnabled } from './hotelyar-enabled';
import { HotelProviderSettingsService } from './hotel-provider-settings.service';
import { GrsClient } from './providers/eghamat24/grs.types';
import { Injectable, Optional, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { HotelBooking, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { GdsClient, GdsReserveReport } from './providers/hotelyar/gds.types';
import {
  HotelyarCancelDecision,
  ProviderIdentityMismatch,
  assertProviderIdentity,
  decideCancellation,
  lastChange,
  statusSaysRejected,
} from './providers/hotelyar/hotelyar-cancel';
import { TourismWebhookService } from './tourism-webhook.service';

/** `off` | `dry-run` فقط استعلام | `apply` پیش‌فرض در حالت زنده */
export type HotelyarSyncMode = 'off' | 'dry-run' | 'apply';

export function hotelyarSyncMode(): HotelyarSyncMode {
  const live = process.env.GDS_MODE === 'live';
  if (!live && process.env.SMS_MODE !== 'console') return 'off';
  const value = process.env.HOTELYAR_STATUS_SYNC?.trim().toLowerCase();
  if (!value)
    return live ? 'apply' : process.env.GDS_MODE === 'mock' ? 'dry-run' : 'off';
  return value === 'apply' || value === 'dry-run' ? value : 'off';
}

export interface HotelyarSyncOutcome {
  referenceNo: string;
  status: HotelBooking['status'];
  /** reported = هتل‌یار رزرو را برنگرداند/خطا داد */
  result:
    | 'no-change'
    | 'not-found'
    | 'mismatch'
    | 'error'
    | 'would-apply'
    | 'applied'
    | 'duplicate';
  decision: HotelyarCancelDecision['kind'] | null;
  refund: string | null;
  providerStatus: string | null;
  error?: string;
}

export type HotelyarInspection =
  | { result: 'unsupported' }
  | { result: 'error'; error: string }
  | { result: 'not-found' }
  | { result: 'mismatch'; error: string; report: GdsReserveReport }
  | {
      result: 'ok';
      report: GdsReserveReport;
      decision: HotelyarCancelDecision;
    };

/** رزروهایی که هنوز ممکن است از سمت هتل‌یار لغو شوند */
const OPEN_STATUSES = ['PENDING', 'CONFIRMED', 'CANCEL_REQUESTED'] as const;
/** تا این مدت بعد از تاریخ ورود هنوز وضعیت را می‌پرسیم */
const LOOKBACK_MS = 60 * 24 * 60 * 60 * 1000;
export const HOTELYAR_SYNC_BATCH = 50;

/**
 * همگام‌سازی دوره‌ای لغو از سمت هتل‌یار.
 *
 * webhook تنها راه فهمیدن لغو بود؛ اگر رویداد نرسید (آدرس ثبت‌نشده، API
 * پایین، اکشن ناشناخته) رزرو تا ابد «در انتظار تأیید» یا «قطعی» می‌ماند و
 * پول کارمند برنمی‌گشت. این سرویس رزروهای باز هتل‌یار را با متد `report`
 * می‌پرسد و لغو قطعی را از همان مسیر امن webhook (`applyProviderCancel`،
 * با ادعای اتمی ضد برگشت مضاعف) اعمال می‌کند.
 *
 * رزروهای معلق علاوه بر گردش عمومی در صف سریع بررسی می‌شوند.
 */
@Injectable()
export class HotelyarStatusSync {
  private readonly logger = new Logger(HotelyarStatusSync.name);
  private running = false;
  /**
   * مکان‌نمای گردش دسته‌ها (آخرین id دیده‌شده) — فقط در حافظه، تا dry-run
   * و رزروهای بدون تغییر هیچ نوشتنی در DB نداشته باشند. با رسیدن به انتهای
   * فهرست (یا ری‌استارت) از ابتدا شروع می‌شود؛ پس هر رزرو باز حداکثر هر
   * ⌈تعداد/۵۰⌉ دوره یک بار خوانده می‌شود و هیچ رزروی جا نمی‌ماند.
   */
  private cursor: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gds: GdsClient,
    private readonly webhook: TourismWebhookService,
    @Optional() private readonly grs?: GrsClient,
    @Optional() private readonly providerSettings?: HotelProviderSettingsService,
  ) {}

  /** هتل‌یار فعال است؟ — از تنظیمات دیتابیس (با fallback به env) */
  private async isHotelyarEnabled(): Promise<boolean> {
    if (this.providerSettings) {
      return (await this.providerSettings.resolve()).hotelyarEnabled;
    }
    return hotelyarEnabled();
  }

  private pendingCursor: string | null = null;
  private pendingRunning = false;
  private readonly nextCheck = new Map<string, number>();

  @Interval(120_000)
  async pollPending(): Promise<void> {
    const mode = hotelyarSyncMode();
    if (mode === 'off' || this.pendingRunning) return;
    this.pendingRunning = true;
    try {
      let bookings = await this.page(this.pendingCursor, true);
      if (!bookings.length && this.pendingCursor)
        bookings = await this.page(null, true);
      this.pendingCursor =
        bookings.length === HOTELYAR_SYNC_BATCH
          ? bookings[bookings.length - 1].id
          : null;
      for (const booking of bookings) {
        try {
          await this.checkPending(booking, mode === 'apply');
        } catch (error) {
          this.logger.error('Pending booking sync failed', error);
        }
      }
    } finally {
      this.pendingRunning = false;
    }
  }

  async refresh(employeeId: string, id: string) {
    const mode = hotelyarSyncMode();
    if (mode === 'off')
      return { changed: false, retryAfter: 60, unavailable: true };
    const booking = await this.prisma.hotelBooking.findFirst({
      where: {
        id,
        employeeId,
        provider: { in: ['hy', 'eg'] },
        status: 'PENDING',
        providerReserveId: { not: null },
        refundedAmount: null,
        refundReviewRequired: false,
      },
    });
    if (!booking) return { changed: false, reload: true, retryAfter: 60 };
    if (booking.provider === 'eg' && !egLive())
      return { changed: false, unavailable: true, retryAfter: 60 };
    const outcome = await this.checkPending(booking, mode === 'apply');
    return {
      changed: outcome?.result === 'applied',
      reload: outcome?.result === 'applied' || outcome?.result === 'duplicate',
      unavailable:
        !!outcome &&
        ['error', 'mismatch', 'not-found'].includes(outcome.result),
      retryAfter: Math.max(
        0,
        Math.ceil(((this.nextCheck.get(id) ?? 0) - Date.now()) / 1000),
      ),
    };
  }

  private async checkPending(booking: HotelBooking, apply: boolean) {
    const now = Date.now();
    for (const [id, until] of this.nextCheck)
      if (until <= now) this.nextCheck.delete(id);
    if (this.nextCheck.has(booking.id)) return null;
    this.nextCheck.set(booking.id, now + 60_000);
    return this.syncBooking(booking, apply);
  }

  @Interval(15 * 60_000)
  async tick(): Promise<void> {
    const mode = hotelyarSyncMode();
    if (mode === 'off' || this.running) {
      return;
    }
    this.running = true;
    try {
      const outcomes = await this.syncOpen(mode === 'apply');
      const acted = outcomes.filter(
        (o) => o.result === 'applied' || o.result === 'would-apply',
      );
      if (acted.length > 0) {
        this.logger.warn(
          `همگام‌سازی هتل‌یار (${mode}): ${acted.map((o) => `${o.referenceNo}=${o.result}/${o.decision}`).join(', ')}`,
        );
      }
    } catch (error) {
      this.logger.error('همگام‌سازی وضعیت هتل‌یار شکست خورد', error as Error);
    } finally {
      this.running = false;
    }
  }

  async syncOpen(apply: boolean): Promise<HotelyarSyncOutcome[]> {
    let bookings = await this.page(this.cursor);
    if (bookings.length === 0 && this.cursor !== null) {
      // انتهای دور قبلی — از ابتدا
      bookings = await this.page(null);
    }
    // دستهٔ ناقص یعنی به انتهای فهرست رسیدیم؛ دورهٔ بعد از ابتدا
    this.cursor =
      bookings.length < HOTELYAR_SYNC_BATCH
        ? null
        : bookings[bookings.length - 1].id;
    const outcomes: HotelyarSyncOutcome[] = [];
    for (const booking of bookings) {
      const outcome =
        apply && booking.status === 'PENDING'
          ? await this.checkPending(booking, apply)
          : await this.syncBooking(booking, apply);
      if (outcome) outcomes.push(outcome);
    }
    return outcomes;
  }

  /** ترتیب ثابت id (نه updatedAt که برای رزرو بدون تغییر عوض نمی‌شود) */
  private async page(
    after: string | null,
    pendingOnly = false,
  ): Promise<HotelBooking[]> {
    // هتل‌یار غیرفعال ⇒ رزروهای hy خودکار استعلام نمی‌شوند (صفر call به API او)
    const hyCondition: Prisma.HotelBookingWhereInput[] =
      (await this.isHotelyarEnabled())
      ? [
          {
            provider: 'hy',
            status: pendingOnly ? 'PENDING' : { in: [...OPEN_STATUSES] },
          },
        ]
      : [];
    return this.prisma.hotelBooking.findMany({
      where: {
        OR: [
          ...hyCondition,
          { provider: 'eg', status: 'PENDING', refundReviewRequired: false },
        ],
        providerReserveId: { not: null },
        refundedAmount: null,
        checkin: { gte: new Date(Date.now() - LOOKBACK_MS) },
        ...(after ? { id: { gt: after } } : {}),
      },
      orderBy: { id: 'asc' },
      take: HOTELYAR_SYNC_BATCH,
    });
  }

  /**
   * استعلام فقط‌خواندنی یک رزرو از هتل‌یار: گزارش، تطبیق قطعی شناسه و تصمیم
   * لغو. هیچ نوشتنی ندارد؛ همگام‌سازی و پنل استرداد ادمین هر دو از همین
   * استفاده می‌کنند تا یک رزرو در دو جا دو جور قضاوت نشود.
   */
  async inspect(booking: HotelBooking): Promise<HotelyarInspection> {
    if (booking.provider !== 'hy' || !booking.providerReserveId) {
      return { result: 'unsupported' };
    }
    let report: GdsReserveReport | null;
    try {
      report = await this.gds.report(booking.providerReserveId);
    } catch (error) {
      return {
        result: 'error',
        error: error instanceof Error ? error.message : String(error),
      };
    }
    if (!report) {
      // نبودن رزرو در هتل‌یار لغو قطعی نیست — هرگز به اعتبار تبدیل نمی‌شود
      return { result: 'not-found' };
    }
    try {
      // گزارش باید قطعاً مال همین رزرو باشد، وگرنه هیچ اثری ندارد
      assertProviderIdentity(booking, booking.providerReserveId, report);
    } catch (error) {
      if (error instanceof ProviderIdentityMismatch) {
        return { result: 'mismatch', error: error.message, report };
      }
      throw error;
    }
    return {
      result: 'ok',
      report,
      decision: decideCancellation(report, booking.amount),
    };
  }

  /** یک رزرو؛ با apply=false هیچ نوشتنی انجام نمی‌شود */
  async syncBooking(
    booking: HotelBooking,
    apply: boolean,
  ): Promise<HotelyarSyncOutcome> {
    const base = {
      referenceNo: booking.referenceNo,
      status: booking.status,
      decision: null,
      refund: null,
      providerStatus: null,
    };
    if (booking.provider === 'eg') {
      const code = booking.providerReserveId;
      if (
        !this.grs ||
        !egLive() ||
        !code ||
        booking.status !== 'PENDING' ||
        booking.refundReviewRequired
      )
        return { ...base, result: 'no-change' };
      const d = await this.grs.reserveDetails(code).catch(() => undefined);
      if (!d) return { ...base, result: d === null ? 'not-found' : 'error' };
      if (!matchesEg(booking, d)) return { ...base, result: 'mismatch' };
      const rejected = ['rejected', 'overbooking'].includes(d.status);
      if (!rejected && !['booked', 'definite'].includes(d.status))
        return { ...base, result: 'no-change' };
      const outcome: HotelyarSyncOutcome = {
        ...base,
        providerStatus: d.status,
        result: 'would-apply',
      };
      if (!apply) return outcome;
      const changed = rejected
        ? await this.webhook.applyProviderCancel(
            booking,
            {
              kind: 'refund',
              refund: booking.amount,
              reason: 'رد رزرو از سوی هتل',
            },
            'sync:reject',
            { reservationId: code },
            'REJECTED',
            booking.amount,
          )
        : await this.webhook.confirmPending(booking);
      return { ...outcome, result: changed ? 'applied' : 'duplicate' };
    }
    // هتل‌یار غیرفعال ⇒ رزروهای legacyِ hy خودکار استعلام نمی‌شوند (صفر call)
    if (!(await this.isHotelyarEnabled()))
      return { ...base, result: 'no-change' };
    const inspected = await this.inspect(booking);
    if (inspected.result === 'unsupported') {
      return { ...base, result: 'no-change' };
    }
    if (inspected.result !== 'ok') {
      return {
        ...base,
        result: inspected.result,
        ...('error' in inspected ? { error: inspected.error } : {}),
      };
    }
    const { report } = inspected;
    const rejected = statusSaysRejected(report);
    // A conflicting partial return on an offline rejection needs manual review.
    const decision: HotelyarCancelDecision =
      rejected &&
      inspected.decision.kind === 'refund' &&
      inspected.decision.refund !== booking.amount
        ? { kind: 'review', reason: 'مغایرت مبلغ برگشتی با رد درخواست رزرو' }
        : inspected.decision;
    // providerReserveId در inspect قطعی شده است
    const providerReserveId = booking.providerReserveId as string;
    const outcome: HotelyarSyncOutcome = {
      ...base,
      result: 'no-change',
      decision: decision.kind,
      refund: decision.kind === 'refund' ? decision.refund.toString() : null,
      providerStatus:
        report.status === undefined ? null : String(report.status),
    };
    const pending =
      booking.status === 'PENDING' && !booking.refundReviewRequired;
    if (
      pending &&
      decision.kind === 'none' &&
      String(report.status).trim() === '1' &&
      /^[0-9]+$/.test(String(report.totalNights).trim()) &&
      Number(report.totalNights) > 0
    ) {
      if (!apply) return { ...outcome, result: 'would-apply' };
      const changed = await this.webhook.confirmPending(booking, report);
      return { ...outcome, result: changed ? 'applied' : 'duplicate' };
    }
    if (
      decision.kind === 'none' ||
      booking.status === 'CANCEL_REQUESTED' ||
      (rejected && !pending)
    ) {
      return outcome;
    }
    if (!apply) {
      return { ...outcome, result: 'would-apply' };
    }

    const changeId = `sync:${String(lastChange(report)?.changeId ?? report.status ?? '')}`;
    const event = await this.prisma.gdsWebhookEvent.upsert({
      where: {
        action_reservationId_changeId: {
          action: 'sync_cancel',
          reservationId: providerReserveId,
          changeId,
        },
      },
      create: {
        action: 'sync_cancel',
        reservationId: providerReserveId,
        changeId,
        payload: report as object,
        bookingId: booking.id,
      },
      update: {},
    });
    const changed = await this.webhook.applyProviderCancel(
      booking,
      decision,
      rejected ? 'sync:reject' : 'sync:report',
      { reservationId: providerReserveId, report },
      rejected ? 'REJECTED' : 'CANCELED',
    );
    await this.prisma.gdsWebhookEvent.update({
      where: { id: event.id },
      data: { processedAt: new Date(), error: null },
    });
    return { ...outcome, result: changed ? 'applied' : 'duplicate' };
  }
}
