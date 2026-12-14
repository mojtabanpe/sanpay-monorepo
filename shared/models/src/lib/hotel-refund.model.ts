/**
 * پنل استرداد رزرو هتل در ادمین. همهٔ مبالغ رشتهٔ عدد صحیح **ریال** هستند
 * (BigInt سمت سرور).
 */

export type HotelRefundMode = 'cancel' | 'resolve';

export interface HotelRefundProvider {
  /**
   * ok = گزارش هتل‌یار خوانده و با رزرو ما تطبیق قطعی خورد
   * unsupported = رزرو هتل‌یاری نیست یا شناسهٔ هتل‌یار ندارد
   */
  result: 'ok' | 'unsupported' | 'not-found' | 'mismatch' | 'error';
  /** وضعیت خام گزارش هتل‌یار */
  status: string | null;
  /** none = لغو اعلام نشده | refund = لغو با مبلغ قطعی | review = لغو با مبلغ نامعلوم */
  decision: 'none' | 'refund' | 'review' | null;
  reason: string | null;
  /** مبلغ برگشتی قطعی طبق هتل‌یار */
  refund: string | null;
  /** جریمهٔ اعلام‌شده توسط هتل‌یار؛ null = اعلام نشده */
  penalty: string | null;
  /** مبلغ رزرو منهای برگشتی قطعی (آنچه نزد هتل‌یار می‌ماند)؛ null = نامعلوم */
  deduction: string | null;
  changeId: string | null;
  error: string | null;
}

export interface HotelRefundSourceRow {
  /** نام کیف پول مقصد برگشت */
  wallet: string;
  /** cash = کیف نقدی/شخصی (سهم پرداخت‌شده از درگاه) */
  kind: 'welfare' | 'cash';
  paid: string;
  refunded: string;
  /** مانده قابل برگشت این منبع در همین پرداخت */
  remaining: string;
  /** سهم این منبع از استرداد پیشنهادی (همان منطق UPG) */
  planned: string;
}

export interface HotelRefundActionRow {
  at: string;
  admin: string;
  mode: HotelRefundMode;
  result: 'STARTED' | 'APPLIED' | 'DUPLICATE' | 'FAILED';
  plannedRefund: string;
  refunded: string | null;
  error: string | null;
}

export interface HotelRefundPreview {
  booking: {
    referenceNo: string;
    providerReserveId: string | null;
    provider: string;
    hotelName: string;
    roomType: string;
    checkin: string;
    nights: number;
    status: string;
    amount: string;
    payable: string;
    refundedAmount: string | null;
    refundReviewRequired: boolean;
    canceledAt: string | null;
    settledAt: string | null;
    statusNote: string | null;
  };
  intent: {
    status: string;
    amount: string;
    gatewayAmount: string;
    refundedAmount: string;
  } | null;
  provider: HotelRefundProvider;
  sources: HotelRefundSourceRow[];
  totals: {
    paid: string;
    refunded: string;
    remaining: string;
    planned: string;
  };
  unit: 'ریال';
  mode: HotelRefundMode | null;
  allowed: boolean;
  blockReason: string | null;
  /** اثر انگشت وضعیت فعلی؛ اجرا فقط با همین مقدار پذیرفته می‌شود */
  fingerprint: string;
  checkedAt: string;
  actions: HotelRefundActionRow[];
}

export interface HotelRefundResult {
  outcome: 'applied' | 'duplicate' | 'failed';
  refunded: string | null;
  message: string;
  preview: HotelRefundPreview;
}
