/**
 * تشخیص لغو قطعی یک رزرو هتل‌یار و مبلغی که باید به کارمند برگردد.
 *
 * هم webhook و هم همگام‌سازی دوره‌ای (`HotelyarStatusSync`) از همین تابع‌ها
 * استفاده می‌کنند تا یک قاعده در دو جا دو جور اجرا نشود.
 *
 * اصل: **فقط وقتی اعتبار برمی‌گردد که مبلغ برگشتی قطعی باشد.** اگر هتل‌یار لغو
 * را اعلام کرد ولی مبلغ برگشتی یا جریمه روشن نبود (یا با مبلغ ما نخواند)،
 * رزرو «لغو شده» نشان داده می‌شود ولی پولی جابه‌جا نمی‌شود و رزرو برای بررسی
 * انسانی علامت می‌خورد. اعتبار اضافه، برخلاف اعتبار کم، پس‌گرفتنی نیست.
 */

import { providerRial } from '../money';
import { GdsReserveReport } from './gds.types';

export type HotelyarCancelDecision =
  /** نشانهٔ لغو در گزارش نیست */
  | { kind: 'none' }
  /** لغو قطعی با مبلغ برگشتی مشخص (ریال، حداکثر برابر مبلغ رزرو) */
  | { kind: 'refund'; refund: bigint; reason: string }
  /** لغو شده ولی مبلغ برگشتی نامعلوم/ناسازگار است — بدون اعتباردهی */
  | { kind: 'review'; reason: string };

/** متن‌هایی که در فیلد `status` گزارش هتل‌یار یعنی لغو یا رد نهایی */
const CANCEL_STATUS = /cancel|reject|لغو|کنسل|ابطال|رد\s*شد/i;

/** اکشن‌های webhook که خودشان یعنی لغو (به جز `change` که باید changesLog را خواند) */
export const CANCEL_ACTIONS = new Set([
  'cancel',
  'canceled',
  'cancelled',
  'reserve_cancel',
  'cancel_reserve',
  'cancellation',
]);

/**
 * لغو کامل است اگر آخرین سطر changesLog فقط عملیات کنسلی (operation = 1)
 * داشته باشد. ترکیب کنسلی با عملیات دیگر (مثلاً کنسلی یک مسافر و تغییر
 * دیگری) یا باقی‌ماندن شب فعال در رزرو تأییدشده (`status: 1` و `totalNights > 0`)
 * لغو جزئی است و خودکار تصمیم نمی‌گیریم.
 */
export function cancellationKind(
  report: GdsReserveReport | undefined,
): 'full' | 'partial' | 'none' {
  const remainingNights =
    statusIsConfirmed(report) && (numeric(report?.totalNights) ?? 0) > 0;
  const changes = lastChange(report)?.detail?.changes ?? [];
  const cancels = changes.filter((change) => Number(change.operation) === 1);
  if (cancels.length === 0) {
    return remainingNights && hasAnyCancelOperation(report)
      ? 'partial'
      : 'none';
  }
  if (remainingNights) {
    return 'partial';
  }
  return cancels.length === changes.length ? 'full' : 'partial';
}

function statusIsConfirmed(report: GdsReserveReport | undefined): boolean {
  const status = report?.status;
  return status === 1 || (typeof status === 'string' && status.trim() === '1');
}

function hasAnyCancelOperation(report: GdsReserveReport | undefined): boolean {
  return (report?.changesLog ?? []).some((entry) =>
    (entry.detail?.changes ?? []).some(
      (change) => Number(change.operation) === 1,
    ),
  );
}

/**
 * کنسلی کامل پس از تأیید رزرو در هتل‌یار:
 * طبق تأیید رسمی پشتیبانی فنی هتل‌یار (WorldGDS)، پس از بوک قطعی `status`
 * برابر `1` (یا `'1'`) می‌ماند ولی `totalNights` صراحتاً `0` (یا `'0'`) می‌شود.
 * رشتهٔ خالی (`""`) یا نبودن `totalNights` هرگز صفر حساب نمی‌شود.
 */
export function statusSaysConfirmedFullCancel(
  report: GdsReserveReport | undefined,
): boolean {
  return statusIsConfirmed(report) && numeric(report?.totalNights) === 0;
}

/**
 * وضعیت گزارش صراحتاً رد شدن درخواست بوک در هتل‌یار است؟
 * طبق تأیید رسمی پشتیبانی هتل‌یار (WorldGDS)، `status: -1` یعنی درخواست رزرو
 * هیچ‌وقت تأیید نشده و رد شده است (جریمه صفر، کل مبلغ قابل استرداد).
 */
export function statusSaysRejected(
  report: GdsReserveReport | undefined,
): boolean {
  const status = report?.status;
  return (
    status === -1 || (typeof status === 'string' && status.trim() === '-1')
  );
}

/** وضعیت گزارش صراحتاً لغو/رد است؟ (کدهای عددی ناشناخته عمداً «نه» هستند؛ `-1` = رد بوک، `1` + `totalNights: 0` = کنسلی کامل پس از بوک) */
export function statusSaysCanceled(
  report: GdsReserveReport | undefined,
): boolean {
  if (statusSaysRejected(report) || statusSaysConfirmedFullCancel(report)) {
    return true;
  }
  const status = report?.status;
  return typeof status === 'string' && CANCEL_STATUS.test(status);
}

/**
 * تصمیم لغو بر اساس گزارش هتل‌یار.
 *
 * @param amount مبلغی که از کارمند گرفته‌ایم (ریال)
 * @param forced اکشن webhook خودش لغو بوده (مثل `reserve_cancel`)
 */
export function decideCancellation(
  report: GdsReserveReport | undefined,
  amount: bigint,
  forced = false,
): HotelyarCancelDecision {
  const kind = cancellationKind(report);
  if (kind === 'partial') {
    return {
      kind: 'review',
      reason: 'لغو جزئی از سمت هتل‌یار — نیازمند بررسی',
    };
  }
  const rejected = statusSaysRejected(report);
  const canceled =
    forced || kind === 'full' || rejected || statusSaysCanceled(report);
  if (!canceled) {
    return { kind: 'none' };
  }

  const price = lastChange(report)?.detail?.price;
  const back = numeric(price?.totalReturnToCustomer);
  const penalty = numeric(price?.totalCustomerPenalty);

  let refund: bigint | null = null;
  if (back !== null) {
    refund = BigInt(providerRial(back));
  } else if (penalty === 0) {
    // جریمه صراحتاً صفر اعلام شده — کل مبلغ برمی‌گردد
    refund = amount;
  } else if (rejected && penalty === null) {
    // رد درخواست بوک (status: -1) بدون جریمه یا مبلغ صریح در changesLog: کل مبلغ قابل استرداد است
    refund = amount;
  }

  if (refund === null) {
    return {
      kind: 'review',
      reason: 'لغو از سمت هتل‌یار؛ مبلغ برگشتی اعلام نشده — نیازمند بررسی',
    };
  }
  if (refund < 0n || refund > amount) {
    return {
      kind: 'review',
      reason:
        'لغو از سمت هتل‌یار؛ مبلغ برگشتی با مبلغ رزرو نمی‌خواند — نیازمند بررسی',
    };
  }
  return {
    kind: 'refund',
    refund,
    reason:
      refund === amount
        ? rejected
          ? 'درخواست رزرو از سمت هتل‌یار رد شد'
          : 'رزرو از سمت هتل‌یار لغو شد'
        : 'رزرو از سمت هتل‌یار با جریمه لغو شد',
  };
}

export function lastChange(report: GdsReserveReport | undefined) {
  const log = report?.changesLog ?? [];
  return log.length > 0 ? log[log.length - 1] : undefined;
}

function numeric(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (
    typeof value === 'string' &&
    value.trim() !== '' &&
    Number.isFinite(Number(value))
  ) {
    return Number(value);
  }
  return null;
}

/** گزارش/رویداد هتل‌یار قطعاً مال همین رزرو نیست — هیچ اثری اعمال نمی‌شود */
export class ProviderIdentityMismatch extends Error {
  constructor(reason: string) {
    super(`عدم تطبیق شناسهٔ هتل‌یار: ${reason}`);
  }
}

/**
 * تطبیق قطعی پیش از هر اثر مالی یا تغییر وضعیت.
 *
 * - `reservationId` (از بدنهٔ webhook یا شناسه‌ای که report با آن خوانده شد)
 *   باید با `providerReserveId` رزرو ما برابر باشد. رزروِ بدون providerReserveId
 *   (ثبت نیمه‌کاره) فقط با `externalId` گزارش برابر شمارهٔ پیگیری ما پذیرفته می‌شود.
 * - اگر گزارشی هست، `reservationId` آن **باید وجود داشته باشد** و برابر باشد؛
 *   `externalId` اگر آمده باید همان شمارهٔ پیگیری ما باشد.
 */
export function assertProviderIdentity(
  booking: { providerReserveId: string | null; referenceNo: string },
  reservationId: string | number | null | undefined,
  report?: GdsReserveReport | null,
): void {
  const rid = String(reservationId ?? '').trim();
  if (!rid) {
    throw new ProviderIdentityMismatch('شناسهٔ رزرو هتل‌یار خالی است');
  }
  if (booking.providerReserveId) {
    if (booking.providerReserveId !== rid) {
      throw new ProviderIdentityMismatch('شناسهٔ رزرو با رزرو ما نمی‌خواند');
    }
  } else if (
    !report ||
    String(report.externalId ?? '') !== booking.referenceNo
  ) {
    throw new ProviderIdentityMismatch(
      'رزرو ما شناسهٔ هتل‌یار ندارد و externalId گزارش هم نمی‌خواند',
    );
  }
  if (report) {
    const reported = String(report.reservationId ?? '').trim();
    if (!reported) {
      throw new ProviderIdentityMismatch('گزارش شناسهٔ رزرو ندارد');
    }
    if (reported !== rid) {
      throw new ProviderIdentityMismatch('شناسهٔ گزارش با رزرو نمی‌خواند');
    }
    if (
      report.externalId !== undefined &&
      report.externalId !== null &&
      String(report.externalId) !== booking.referenceNo
    ) {
      throw new ProviderIdentityMismatch(
        'externalId گزارش با پیگیری ما نمی‌خواند',
      );
    }
  }
}
