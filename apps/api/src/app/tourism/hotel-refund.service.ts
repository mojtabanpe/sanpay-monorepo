import { createHash } from 'node:crypto';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type {
  HotelRefundMode,
  HotelRefundPreview,
  HotelRefundProvider,
  HotelRefundResult,
} from '@sanpay/models';
import { HotelBooking } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  planRefund,
  refundSources,
  type RefundSourceNet,
} from '../upg/upg-refund-plan';
import {
  HotelyarInspection,
  HotelyarStatusSync,
} from './hotelyar-status-sync.service';
import { HotelyarRecoveryService } from './hotelyar-recovery.controller';
import {
  HotelyarCancelDecision,
  lastChange,
} from './providers/hotelyar/hotelyar-cancel';
import { TourismWebhookService } from './tourism-webhook.service';

/** اقدام STARTED قدیمی‌تر از این، رهاشده حساب می‌شود و قابل تکرار است */
export const HOTEL_REFUND_STALE_MS = 5 * 60_000;

const OPEN_STATUSES = new Set(['PENDING', 'CONFIRMED', 'CANCEL_REQUESTED']);
const CLOSED_STATUSES = new Set(['CANCELED', 'REJECTED']);

export interface HotelRefundAdmin {
  sub: string;
  username: string;
}

/** پیش‌نمایش به‌اضافهٔ چیزهایی که اجرا لازم دارد ولی به UI نمی‌رود */
interface Inspected {
  preview: HotelRefundPreview;
  booking: HotelBooking;
  inspection: HotelyarInspection;
  planned: bigint;
  requestId: string | null;
}

/**
 * پنل استرداد رزرو هتل‌یار در ادمین.
 *
 * - `preview` فقط خواندنی است: گزارش هتل‌یار، تطبیق قطعی شناسه، تصمیم لغو و
 *   تقسیم برگشت بین منابع با **همان** `planRefund` که `UpgService.refund`
 *   اجرا می‌کند. هیچ نوشتنی در DB یا هتل‌یار ندارد.
 * - `execute` پیش‌نمایش را از نو می‌سازد؛ اگر اجازه نداشت یا اثر انگشتش با
 *   آنچه ادمین تأیید کرد فرق داشت، 409 با پیش‌نمایش تازه و هیچ پولی
 *   جابه‌جا نمی‌شود. اقدام با یکتایی (رزرو، اثر انگشت) ثبت می‌شود و اعمال
 *   از همان مسیرهای ادعای اتمی webhook/همگام‌سازی می‌گذرد، با شرط اضافهٔ
 *   «مبلغ واقعی = مبلغ تأییدشده» داخل همان تراکنش.
 */
@Injectable()
export class HotelRefundService {
  private readonly logger = new Logger(HotelRefundService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly recovery: HotelyarRecoveryService,
    private readonly sync: HotelyarStatusSync,
    private readonly webhook: TourismWebhookService,
  ) {}

  async preview(ref: string): Promise<HotelRefundPreview> {
    return (await this.inspect(ref.trim())).preview;
  }

  async execute(
    ref: string,
    fingerprint: string,
    admin: HotelRefundAdmin,
  ): Promise<HotelRefundResult> {
    const fresh = await this.inspect(ref.trim());
    const { preview, booking, inspection, planned, requestId } = fresh;
    if (!preview.allowed || !preview.mode) {
      throw conflict(preview.blockReason ?? 'استرداد مجاز نیست', preview);
    }
    if (preview.fingerprint !== fingerprint) {
      throw conflict(
        'وضعیت یا مبالغ از زمان استعلام تغییر کرده — هیچ پولی جابه‌جا نشد؛ استعلام تازه را بررسی و دوباره تأیید کنید',
        preview,
      );
    }
    if (inspection.result !== 'ok' || inspection.decision.kind !== 'refund') {
      // allowed بدون تصمیم قطعی ممکن نیست؛ محض اطمینان
      throw conflict('تصمیم لغو هتل‌یار قطعی نیست', preview);
    }
    const decision = inspection.decision;
    const mode = preview.mode;

    const actionId = await this.claimAction(
      booking.id,
      fingerprint,
      admin,
      mode,
      planned,
    );
    if (!actionId) {
      throw conflict(
        'همین تأیید قبلاً ثبت شده یا در حال اجراست — اجرای تکراری انجام نشد',
        preview,
      );
    }

    let outcome: HotelRefundResult['outcome'];
    let refunded: bigint | null = null;
    let message: string;
    try {
      if (mode === 'cancel') {
        const changed = await this.webhook.applyProviderCancel(
          booking,
          decision,
          'admin-panel',
          {
            reservationId: booking.providerReserveId as string,
            report: inspection.report,
          },
          'CANCELED',
          planned,
          requestId ? { id: requestId, adminId: admin.sub } : undefined,
        );
        if (changed) {
          const after = await this.prisma.hotelBooking.findUniqueOrThrow({
            where: { id: booking.id },
          });
          refunded = after.refundedAmount ?? 0n;
        }
        outcome = changed ? 'applied' : 'duplicate';
      } else {
        refunded = await this.webhook.resolveReview(
          booking.id,
          decision.refund,
          `${decision.reason} — تأیید پشتیبانی`,
          planned,
        );
        outcome = 'applied';
      }
      message =
        outcome === 'applied'
          ? 'استرداد انجام شد'
          : 'رزرو هم‌زمان از مسیر دیگری (webhook/همگام‌سازی) تعیین تکلیف شده بود — استرداد تکراری انجام نشد';
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      // resolveReview وقتی ادعا شکست بخورد BadRequest می‌دهد = تکراری
      outcome = /قبلاً تعیین تکلیف|منتظر بررسی نیست/.test(text)
        ? 'duplicate'
        : 'failed';
      message =
        outcome === 'duplicate'
          ? 'رزرو هم‌زمان تعیین تکلیف شده بود — استرداد تکراری انجام نشد'
          : `اجرا ناموفق بود و هیچ پولی جابه‌جا نشد: ${text}`;
      this.logger.warn(
        `استرداد پنل ادمین برای ${booking.referenceNo} ${outcome}: ${text}`,
      );
    }

    await this.prisma.hotelRefundAction.update({
      where: { id: actionId },
      data: {
        result:
          outcome === 'applied'
            ? 'APPLIED'
            : outcome === 'duplicate'
              ? 'DUPLICATE'
              : 'FAILED',
        refunded,
        error: outcome === 'applied' ? null : message.slice(0, 500),
        finishedAt: new Date(),
      },
    });
    this.logger.log(
      `استرداد پنل ادمین ${booking.referenceNo} توسط ${admin.username}: ${outcome} (${refunded ?? '-'} ریال)`,
    );

    return {
      outcome,
      refunded: refunded?.toString() ?? null,
      message,
      preview: (await this.inspect(booking.referenceNo)).preview,
    };
  }

  /**
   * ثبت اقدام. یکتایی (bookingId, fingerprint) کلیک دوباره و درخواست هم‌زمان
   * را می‌بندد؛ فقط اقدام FAILED یا STARTED رهاشده دوباره گرفته می‌شود.
   */
  private async claimAction(
    bookingId: string,
    fingerprint: string,
    admin: HotelRefundAdmin,
    mode: HotelRefundMode,
    planned: bigint,
  ): Promise<string | null> {
    try {
      const row = await this.prisma.hotelRefundAction.create({
        data: {
          bookingId,
          fingerprint,
          adminId: admin.sub,
          adminUsername: admin.username,
          mode,
          plannedRefund: planned,
        },
      });
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') {
        throw error;
      }
    }
    const retaken = await this.prisma.hotelRefundAction.updateMany({
      where: {
        bookingId,
        fingerprint,
        OR: [
          { result: 'FAILED' },
          {
            result: 'STARTED',
            createdAt: { lt: new Date(Date.now() - HOTEL_REFUND_STALE_MS) },
          },
        ],
      },
      data: {
        result: 'STARTED',
        adminId: admin.sub,
        adminUsername: admin.username,
        createdAt: new Date(),
        finishedAt: null,
        error: null,
        refunded: null,
      },
    });
    if (retaken.count === 0) {
      return null;
    }
    const row = await this.prisma.hotelRefundAction.findUniqueOrThrow({
      where: { bookingId_fingerprint: { bookingId, fingerprint } },
    });
    return row.id;
  }

  private async inspect(ref: string): Promise<Inspected> {
    const booking = await this.recovery.find(ref);
    const [intent, rows, actions, request] = await Promise.all([
      booking.intentId
        ? this.prisma.paymentIntent.findUnique({
            where: { id: booking.intentId },
          })
        : null,
      booking.intentId
        ? this.prisma.transaction.findMany({
            where: {
              intentId: booking.intentId,
              type: { in: ['PURCHASE', 'REFUND'] },
            },
            include: { allocation: { include: { definition: true } } },
            orderBy: { createdAt: 'asc' },
          })
        : [],
      this.prisma.hotelRefundAction.findMany({
        where: { bookingId: booking.id },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      booking.status === 'CANCEL_REQUESTED'
        ? this.prisma.hotelCancelRequest.findFirst({
            where: {
              bookingId: booking.id,
              employeeId: booking.employeeId,
              status: 'PENDING',
            },
            select: { id: true },
          })
        : null,
    ]);
    const requestId = request?.id ?? null;

    const names = new Map<string, string>();
    for (const row of rows) {
      names.set(row.allocationId, row.allocation.definition.name);
    }
    const sources = refundSources(
      rows.map((row) => ({
        allocationId: row.allocationId,
        type: row.type,
        amount: row.amount,
        personal: row.allocation.definition.kind === 'PERSONAL',
      })),
    );
    const spent = new Map<string, bigint>();
    const live = sources.filter((s) => s.net > 0n).map((s) => s.allocationId);
    if (live.length > 0) {
      const allocations = await this.prisma.walletAllocation.findMany({
        where: { id: { in: live } },
        select: { id: true, spent: true },
      });
      for (const a of allocations) spent.set(a.id, a.spent);
    }

    // فقط برای رزروهایی که منطقاً قابل استرداد از پنل‌اند هتل‌یار را می‌پرسیم
    const inspection: HotelyarInspection = await this.sync.inspect(booking);
    const provider = describeProvider(inspection, booking.amount);
    const decision: HotelyarCancelDecision | null =
      inspection.result === 'ok' ? inspection.decision : null;

    const wanted = decision?.kind === 'refund' ? decision.refund : 0n;
    const plan = planRefund(sources, wanted, (id) => spent.get(id) ?? 0n);
    const plannedOf = new Map(plan.map((p) => [p.allocationId, p.amount]));
    const planned = plan.reduce((sum, p) => sum + p.amount, 0n);

    const mode = modeOf(booking);
    const running = actions.find(
      (a) =>
        a.result === 'STARTED' &&
        Date.now() - a.createdAt.getTime() < HOTEL_REFUND_STALE_MS,
    );
    const blockReason = blockOf({
      booking,
      intent,
      mode,
      provider,
      decision,
      planned,
      running: Boolean(running),
      requestId,
    });

    const ordered = [...sources].sort(refundOrder);
    const sum = (pick: (s: RefundSourceNet) => bigint) =>
      ordered.reduce((total, s) => total + pick(s), 0n);
    const remaining = (s: RefundSourceNet) => (s.net > 0n ? s.net : 0n);

    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          b: [
            booking.id,
            booking.status,
            booking.amount,
            booking.refundedAmount,
            booking.refundReviewRequired,
            booking.settledAt?.toISOString() ?? null,
            booking.providerReserveId,
            requestId,
          ],
          i: intent && [intent.status, intent.refundedAmount],
          s: ordered.map((s) => [
            s.allocationId,
            s.paid,
            s.refunded,
            spent.get(s.allocationId) ?? null,
          ]),
          p: [
            provider.result,
            provider.status,
            provider.decision,
            provider.refund,
            provider.changeId,
          ],
          m: mode,
          plan: plan.map((p) => [p.allocationId, p.amount]),
        }, (_key, value) =>
          typeof value === 'bigint' ? value.toString() : value,
        ),
      )
      .digest('hex');

    const preview: HotelRefundPreview = {
      booking: {
        referenceNo: booking.referenceNo,
        providerReserveId: booking.providerReserveId,
        provider: booking.provider,
        hotelName: booking.hotelName,
        roomType: booking.roomType,
        checkin: booking.checkin.toISOString().slice(0, 10),
        nights: booking.nights,
        status: booking.status,
        amount: booking.amount.toString(),
        payable: booking.payable.toString(),
        refundedAmount: booking.refundedAmount?.toString() ?? null,
        refundReviewRequired: booking.refundReviewRequired,
        canceledAt: booking.canceledAt?.toISOString() ?? null,
        settledAt: booking.settledAt?.toISOString() ?? null,
        statusNote: booking.statusNote,
      },
      intent: intent && {
        status: intent.status,
        amount: intent.amount.toString(),
        gatewayAmount: intent.gatewayAmount.toString(),
        refundedAmount: intent.refundedAmount.toString(),
      },
      provider,
      sources: ordered.map((s) => ({
        wallet: names.get(s.allocationId) ?? '—',
        kind: s.personal ? 'cash' : 'welfare',
        paid: s.paid.toString(),
        refunded: s.refunded.toString(),
        remaining: remaining(s).toString(),
        planned: (plannedOf.get(s.allocationId) ?? 0n).toString(),
      })),
      totals: {
        paid: sum((s) => s.paid).toString(),
        refunded: sum((s) => s.refunded).toString(),
        remaining: sum(remaining).toString(),
        planned: planned.toString(),
      },
      unit: 'ریال',
      mode: blockReason ? null : mode,
      allowed: blockReason === null,
      blockReason,
      fingerprint,
      checkedAt: new Date().toISOString(),
      actions: actions.map((a) => ({
        at: a.createdAt.toISOString(),
        admin: a.adminUsername,
        mode: a.mode as HotelRefundMode,
        result: a.result,
        plannedRefund: a.plannedRefund.toString(),
        refunded: a.refunded?.toString() ?? null,
        error: a.error,
      })),
    };
    return { preview, booking, inspection, planned, requestId };
  }
}

/** همان ترتیب planRefund: اول کیف نقدی، بعد رفاهی‌ها از آخر به اول */
function refundOrder(a: RefundSourceNet, b: RefundSourceNet): number {
  return a.personal !== b.personal ? (a.personal ? -1 : 1) : b.order - a.order;
}

function modeOf(booking: HotelBooking): HotelRefundMode | null {
  if (booking.refundedAmount !== null) return null;
  if (OPEN_STATUSES.has(booking.status) && !booking.refundReviewRequired) {
    return 'cancel';
  }
  if (CLOSED_STATUSES.has(booking.status) && booking.refundReviewRequired) {
    return 'resolve';
  }
  return null;
}

function blockOf(input: {
  booking: HotelBooking;
  intent: { status: string; refundedAmount: bigint } | null;
  mode: HotelRefundMode | null;
  provider: HotelRefundProvider;
  decision: HotelyarCancelDecision | null;
  planned: bigint;
  running: boolean;
  requestId: string | null;
}): string | null {
  const { booking, intent, mode, provider, decision, planned } = input;
  if (booking.provider !== 'hy') {
    return 'فقط رزروهای هتل‌یار از این پنل استرداد می‌شوند';
  }
  if (!booking.intentId) {
    return 'رزرو قدیمی (پیش از UPG) — از این پنل پشتیبانی نمی‌شود';
  }
  if (!intent) {
    return 'پرداخت این رزرو پیدا نشد — مغایرت';
  }
  if (intent.status !== 'COMPLETED') {
    return `پرداخت این رزرو کامل نشده (${intent.status})`;
  }
  if (booking.refundedAmount !== null) {
    return `این رزرو قبلاً تعیین تکلیف شده (برگشت ${booking.refundedAmount} ریال) — تکرار ممکن نیست`;
  }
  if (booking.settledAt) {
    return 'این رزرو با هتل‌یار تسویه شده — استرداد نیازمند بررسی مالی است';
  }
  if (booking.status === 'CANCEL_REQUESTED' && !input.requestId) {
    return 'درخواست کنسلی معتبر و باز برای این رزرو پیدا نشد';
  }
  if (!mode) {
    return `وضعیت رزرو (${booking.status}) از این پنل قابل استرداد نیست`;
  }
  if (input.running) {
    return 'اقدام استرداد دیگری برای این رزرو در حال اجراست';
  }
  if (provider.result === 'unsupported') {
    return 'رزرو شناسهٔ هتل‌یار ندارد — استعلام ممکن نیست';
  }
  if (provider.result === 'error') {
    return 'استعلام هتل‌یار خطا داد — بعداً دوباره استعلام کنید';
  }
  if (provider.result === 'not-found') {
    return 'هتل‌یار این رزرو را برنگرداند — لغو قطعی نیست';
  }
  if (provider.result === 'mismatch') {
    return 'گزارش هتل‌یار با این رزرو تطبیق قطعی ندارد — مغایرت';
  }
  if (!decision || decision.kind === 'none') {
    return 'هتل‌یار لغو این رزرو را اعلام نکرده';
  }
  if (decision.kind === 'review') {
    return `${decision.reason} — مبلغ برگشتی قطعی نیست`;
  }
  if (intent.refundedAmount > 0n) {
    return 'روی پرداخت این رزرو قبلاً برگشت ثبت شده ولی رزرو تعیین تکلیف نشده — مغایرت';
  }
  if (planned !== decision.refund) {
    return `مانده قابل برگشت منابع (${planned}) با مبلغ برگشتی هتل‌یار (${decision.refund}) نمی‌خواند — مغایرت`;
  }
  return null;
}

function describeProvider(
  inspection: HotelyarInspection,
  amount: bigint,
): HotelRefundProvider {
  const empty: HotelRefundProvider = {
    result: inspection.result,
    status: null,
    decision: null,
    reason: null,
    refund: null,
    penalty: null,
    deduction: null,
    changeId: null,
    error: 'error' in inspection ? inspection.error : null,
  };
  if (inspection.result !== 'ok' && inspection.result !== 'mismatch') {
    return empty;
  }
  const report = inspection.report;
  const change = lastChange(report);
  const penalty = toRial(change?.detail?.price?.totalCustomerPenalty);
  const base = {
    ...empty,
    status: report.status === undefined ? null : String(report.status),
    changeId:
      change?.changeId === undefined ? null : String(change.changeId),
    penalty: penalty?.toString() ?? null,
  };
  if (inspection.result === 'mismatch') {
    return base;
  }
  const decision = inspection.decision;
  return {
    ...base,
    decision: decision.kind,
    reason: decision.kind === 'none' ? null : decision.reason,
    refund: decision.kind === 'refund' ? decision.refund.toString() : null,
    deduction:
      decision.kind === 'refund'
        ? (amount - decision.refund).toString()
        : null,
  };
}

function toRial(value: unknown): bigint | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  return Number.isFinite(n) ? BigInt(Math.round(n)) : null;
}

function conflict(message: string, preview: HotelRefundPreview) {
  return new ConflictException({ statusCode: 409, message, preview });
}
