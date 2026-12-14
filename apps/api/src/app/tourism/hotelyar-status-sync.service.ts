import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { HotelBooking } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { GdsClient, GdsReserveReport } from './providers/hotelyar/gds.types';
import {
  HotelyarCancelDecision,
  decideCancellation,
  lastChange,
} from './providers/hotelyar/hotelyar-cancel';
import { TourismWebhookService } from './tourism-webhook.service';

/** `off` (پیش‌فرض) | `dry-run` فقط لاگ | `apply` اعمال لغو */
export type HotelyarSyncMode = 'off' | 'dry-run' | 'apply';

export function hotelyarSyncMode(): HotelyarSyncMode {
  const value = (process.env.HOTELYAR_STATUS_SYNC ?? '').trim().toLowerCase();
  return value === 'apply' || value === 'dry-run' ? value : 'off';
}

export interface HotelyarSyncOutcome {
  referenceNo: string;
  status: HotelBooking['status'];
  /** reported = هتل‌یار رزرو را برنگرداند/خطا داد */
  result:
    | 'no-change'
    | 'not-found'
    | 'error'
    | 'would-apply'
    | 'applied'
    | 'duplicate';
  decision: HotelyarCancelDecision['kind'] | null;
  refund: string | null;
  providerStatus: string | null;
  error?: string;
}

/** رزروهایی که هنوز ممکن است از سمت هتل‌یار لغو شوند */
const OPEN_STATUSES = ['PENDING', 'CONFIRMED'] as const;
/** تا این مدت بعد از تاریخ ورود هنوز وضعیت را می‌پرسیم */
const LOOKBACK_MS = 60 * 24 * 60 * 60 * 1000;
const BATCH = 50;

/**
 * همگام‌سازی دوره‌ای لغو از سمت هتل‌یار.
 *
 * webhook تنها راه فهمیدن لغو بود؛ اگر رویداد نرسید (آدرس ثبت‌نشده، API
 * پایین، اکشن ناشناخته) رزرو تا ابد «در انتظار تأیید» یا «قطعی» می‌ماند و
 * پول کارمند برنمی‌گشت. این سرویس رزروهای باز هتل‌یار را با متد `report`
 * می‌پرسد و لغو قطعی را از همان مسیر امن webhook (`applyProviderCancel`،
 * با ادعای اتمی ضد برگشت مضاعف) اعمال می‌کند.
 *
 * فقط لغو را همگام می‌کند؛ تأیید رزرو آفلاین همچنان از webhook می‌آید،
 * چون معنای کدهای وضعیتِ غیرلغو در report تأیید نشده است.
 */
@Injectable()
export class HotelyarStatusSync {
  private readonly logger = new Logger(HotelyarStatusSync.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gds: GdsClient,
    private readonly webhook: TourismWebhookService,
  ) {}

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
    const bookings = await this.prisma.hotelBooking.findMany({
      where: {
        provider: 'hy',
        status: { in: [...OPEN_STATUSES] },
        providerReserveId: { not: null },
        refundedAmount: null,
        checkin: { gte: new Date(Date.now() - LOOKBACK_MS) },
      },
      orderBy: { updatedAt: 'asc' },
      take: BATCH,
    });
    const outcomes: HotelyarSyncOutcome[] = [];
    for (const booking of bookings) {
      outcomes.push(await this.syncBooking(booking, apply));
    }
    return outcomes;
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
    if (booking.provider !== 'hy' || !booking.providerReserveId) {
      return { ...base, result: 'no-change' };
    }

    let report: GdsReserveReport | null;
    try {
      report = await this.gds.report(booking.providerReserveId);
    } catch (error) {
      return {
        ...base,
        result: 'error',
        error: error instanceof Error ? error.message : String(error),
      };
    }
    if (!report) {
      // نبودن رزرو در هتل‌یار لغو قطعی نیست — هرگز به اعتبار تبدیل نمی‌شود
      return { ...base, result: 'not-found' };
    }

    const decision = decideCancellation(report, booking.amount);
    const outcome: HotelyarSyncOutcome = {
      ...base,
      result: 'no-change',
      decision: decision.kind,
      refund: decision.kind === 'refund' ? decision.refund.toString() : null,
      providerStatus:
        report.status === undefined ? null : String(report.status),
    };
    if (decision.kind === 'none') {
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
          reservationId: booking.providerReserveId,
          changeId,
        },
      },
      create: {
        action: 'sync_cancel',
        reservationId: booking.providerReserveId,
        changeId,
        payload: report as object,
        bookingId: booking.id,
      },
      update: {},
    });
    const changed = await this.webhook.applyProviderCancel(
      booking,
      decision,
      'sync:report',
    );
    await this.prisma.gdsWebhookEvent.update({
      where: { id: event.id },
      data: { processedAt: new Date(), error: null },
    });
    return { ...outcome, result: changed ? 'applied' : 'duplicate' };
  }
}
