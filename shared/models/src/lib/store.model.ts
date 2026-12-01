import { Receipt } from './payment.model';

/** کیف پولی که در یک فروشگاه قابل خرج است — نمای خلاصه برای فهرست فروشگاه‌ها */
export interface StoreWalletBadge {
  /** شناسهٔ WalletAllocation */
  allocationId: string;
  name: string;
  icon: string | null;
  /** ماندهٔ قابل خرج در این فروشگاه (ریال) */
  remaining: number;
}

/** یک فروشگاه طرف قرارداد که کارمند با کیف‌پول‌های خودش می‌تواند از آن خرید کند */
export interface EmployeeStore {
  id: string;
  /** کد کوتاه فروشگاه — همان چیزی که روی QR صندوق چاپ شده */
  code: string;
  name: string;
  category: string | null;
  city: string | null;
  address: string | null;
  phone: string | null;
  logoUrl: string | null;
  latitude: number | null;
  longitude: number | null;
  /** کیف‌پول‌های کارمند که در این فروشگاه اعتبار دارند */
  wallets: StoreWalletBadge[];
  /** جمع ماندهٔ کیف‌پول‌های بالا (ریال) */
  totalAvailable: number;
}

/** پروفایل فروشگاهِ واردشده در پنل فروشنده (`GET /api/store/me`) */
export interface StoreProfile {
  id: string;
  name: string;
  /** کد کوتاه — محتوای QR صندوق `SANPAY:S:<code>` است */
  code: string;
  category: string | null;
  phone: string | null;
  city: string | null;
  address: string | null;
  logoUrl: string | null;
  latitude: number | null;
  longitude: number | null;
  /** فروشنده رمز را خودش عوض کرده؛ تغییر بعدی کد پیامکی می‌خواهد، نه رمز فعلی */
  passwordChanged: boolean;
  /** موبایلی که کد تغییر رمز به آن می‌رود، پوشیده (`0912***6789`)؛ null = موبایل ثبت نشده */
  otpPhone: string | null;
}

/** پاسخ ارسال کد تغییر رمز پنل فروشگاه */
export interface StorePasswordOtpChallenge {
  /** پوشیده، مثل `0912***6789` */
  phone: string;
  expiresInSeconds: number;
  retryAfterSeconds: number;
}

/** جمع فروش در یک بازهٔ زمانی */
export interface StoreStatsBucket {
  /** جمع مبلغ (ریال) */
  total: number;
  /** تعداد خرید */
  count: number;
}

/** فروش یک روز — برای نمودار داشبورد فروشنده */
export interface StoreStatsPoint {
  /** `YYYY-MM-DD` میلادی، به وقت تهران */
  date: string;
  total: number;
}

/** آمار فروش فروشگاه (`GET /api/store/stats`) */
export interface StoreStats {
  today: StoreStatsBucket;
  week: StoreStatsBucket;
  month: StoreStatsBucket;
  /** ۷ روز گذشته، شامل روزهای بدون فروش با مقدار صفر */
  series: StoreStatsPoint[];
}

export type StoreSettlementStatus =
  'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED';

export interface StorePaymentReportRow {
  id: string;
  receiptNo: string;
  employeeName: string;
  amount: number;
  createdAt: string;
  settlement: {
    status: StoreSettlementStatus;
    settledAt: string | null;
    followUpCode: string | null;
  };
}

/** گزینه‌های فیلتر گزارش پرداخت‌های فروشگاه */
export interface StorePaymentReportFilters {
  wallets: Array<{ id: string; name: string; companyId: string }>;
  companies: Array<{ id: string; name: string }>;
}

export interface StorePaymentReport {
  items: StorePaymentReportRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    count: number;
    amount: number;
    settledCount: number;
    settledAmount: number;
    /** مبلغی که هنوز به حساب فروشگاه تسویه نشده (جمع − تسویه‌شده) */
    pendingAmount: number;
  };
}

export type SettlementDisplayStatus =
  'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED';

export interface MerchantPaymentIntentResult {
  intentId: string;
  expiresInSeconds: number;
  retryAfterSeconds: number;
}

export interface CreateMerchantPaymentIntentInput {
  nationalCode: string;
  phone: string;
  amount: number;
  idempotencyKey?: string;
}

export interface VerifyMerchantPaymentIntentInput {
  intentId: string;
  code: string;
}

/**
 * نتیجهٔ تأیید OTP در پنل فروشگاه. اگر اعتبار کارمند کافی بود همان‌جا رسید
 * برمی‌گردد؛ وگرنه لینک پرداخت باقی مبلغ با پیامک برای کارمند می‌رود و رسید
 * بعد از پرداخت او از طریق جریان زندهٔ پنل (SSE) می‌رسد.
 */
export type MerchantPaymentVerifyResult =
  | { status: 'COMPLETED'; receipt: Receipt }
  | {
      status: 'AWAITING_EMPLOYEE';
      upgIntentId: string;
      /** سهم اعتبار (ریال) */
      creditAmount: number;
      /** سهمی که کارمند باید با کارت بدهد (ریال) */
      cardAmount: number;
    };
