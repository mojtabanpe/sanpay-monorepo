import { Receipt } from './payment.model';

/**
 * UPG — درگاه پرداخت یکپارچه (docs/upg.md). هر پرداخت کارمند یک «درخواست
 * پرداخت» است که بخش خرید می‌سازد و UPG تصمیم می‌گیرد از اعتبار، کارت یا هر
 * دو تأمین شود.
 */
export type PaymentIntentPurpose = 'STORE' | 'HOTEL' | 'FLIGHT';

export type PaymentIntentStatus =
  | 'PENDING'
  | 'AWAITING_GATEWAY'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED'
  | 'EXPIRED'
  | 'CANCELED';

/** پاسخ بخش خرید وقتی خرید را به UPG می‌سپارد */
export interface UpgIntentCreated {
  intentId: string;
}

/** یک منبع پول قابل انتخاب در صفحهٔ UPG */
export interface UpgSource {
  allocationId: string;
  name: string;
  icon: string | null;
  /** بیشترین مبلغ قابل کسر (ریال) */
  max: number;
  /**
   * `PERSONAL` مانده‌ای است که از پرداخت‌های کارتی قبلی برگشته — به کاربر
   * به‌عنوان «کیف پول» نشان داده نمی‌شود.
   */
  kind: 'WELFARE' | 'PERSONAL';
  /**
   * مبلغ این منبع خودکار و کامل برداشت می‌شود و کاربر نمی‌تواند تغییرش دهد
   * (ماندهٔ نقدی کارمند در خرید گردشگری — سرور همین را اجبار می‌کند).
   */
  locked?: boolean;
}

export interface UpgLine {
  allocationId: string;
  /** مبلغ (ریال) */
  amount: number;
}

export interface UpgPayInput {
  /** سهم هر منبع؛ باقی‌ماندهٔ مبلغ با کارت پرداخت می‌شود */
  lines: UpgLine[];
}

/** جزئیات پرداخت کارتی که روی رسید نشان داده می‌شود */
export interface UpgGatewayInfo {
  bankFee?: number;
  amount: number;
  status:
    'CREATED' | 'REDIRECTED' | 'VERIFIED' | 'FAILED' | 'EXPIRED' | 'UNKNOWN';
  traceNumber: string | null;
  referenceNumber: string | null;
  terminal: string | null;
  maskedCard: string | null;
}

/** چیزی که بعد از پرداخت موفق نشان داده می‌شود — به نوع خرید بستگی دارد */
export type UpgResult =
  | { kind: 'store-receipt'; receipt: Receipt }
  | { kind: 'link'; path: string; label: string };

export interface UpgIntentView {
  id: string;
  purpose: PaymentIntentPurpose;
  status: PaymentIntentStatus;
  title: string;
  subtitle: string | null;
  /** مبلغ کل (ریال) */
  amount: number;
  /** سهم کارت در آخرین تقسیم (ریال) */
  bankFee?: number;
  gatewayAmount: number;
  failureReason: string | null;
  expiresAt: string;
  sources: UpgSource[];
  /** تقسیم پیشنهادی: اول اعتبار، باقی کارت */
  suggested: UpgLine[];
  /** درگاهی برای پرداخت کارتی فعال است؟ اگر نه، کل مبلغ باید از اعتبار باشد */
  cardAvailable: boolean;
  /** پرداخت کارتیِ آخرین تلاش، اگر بوده */
  gateway: UpgGatewayInfo | null;
  /** فقط وقتی `COMPLETED` است */
  result: UpgResult | null;
  /** مسیر بازگشت به بخش خرید وقتی کاربر انصراف می‌دهد */
  backPath: string;
}

export type UpgPayResponse =
  { kind: 'redirect'; url: string } | { kind: 'done'; intent: UpgIntentView };

/**
 * «بازگشت پول» پروفایل — ماندهٔ پرداخت‌های کارتی قبلی (مثلاً خریدی که لغو شد)
 * به همان کارت برمی‌گردد. این مانده هرگز به‌عنوان «کیف پول» نمایش داده نمی‌شود.
 */
export type CardRefundStatus =
  'SUBMITTING' | 'PENDING' | 'UNKNOWN' | 'SUCCEEDED' | 'FAILED' | 'DENIED';

export interface CardRefundItem {
  bankFee: number;
  id: string;
  /** ریال */
  amount: number;
  status: CardRefundStatus;
  /** کارتی که پول به آن برمی‌گردد */
  maskedCard: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface CardRefundSummary {
  /** ماندهٔ پرداخت‌های کارتی (ریال) */
  balance: number;
  /** چقدر از آن از طریق درگاه قابل بازگشت است (ریال) */
  refundable: number;
  /** کمترین مبلغ یک درخواست (ریال)، مگر کل مانده کمتر باشد */
  minimum: number;
  /** آخرین درخواست‌ها، جدیدترین اول */
  refunds: CardRefundItem[];
}

/** یا `amount` (ریال)، یا `all: true` = کل ماندهٔ قابل واریز که سرور حساب می‌کند */
export interface CardRefundInput {
  quotedFee: number;
  quotedAmount: number;
  /** ریال */
  amount?: number;
  all?: true;
}

/** پیش‌نمایش «واریز وجه به کارت بانکی» — چه مبلغی به کدام کارت */
export interface CardRefundPreview {
  bankFee: number;
  netAmount: number;
  /** ماندهٔ پرداخت‌های کارتی (ریال) */
  balance: number;
  /** مبلغی که با «واریز کل مبلغ» برمی‌گردد (ریال) */
  amount: number;
  cards: { maskedCard: string | null; amount: number }[];
}

/** گروه وضعیت برای فهرست واریزها در داشبورد */
export type CardPayoutState =
  'IN_PROGRESS' | 'SUCCEEDED' | 'CREDITED_BACK' | 'NEEDS_REVIEW';

export const CARD_PAYOUT_STATE_LABELS: Record<CardPayoutState, string> = {
  IN_PROGRESS: 'در جریان',
  SUCCEEDED: 'واریز شد',
  CREDITED_BACK: 'ناموفق و برگشته به مانده',
  NEEDS_REVIEW: 'نیاز به بررسی',
};

export function cardPayoutState(status: CardRefundStatus): CardPayoutState {
  switch (status) {
    case 'SUCCEEDED':
      return 'SUCCEEDED';
    case 'FAILED':
    case 'DENIED':
      return 'CREDITED_BACK';
    case 'UNKNOWN':
      return 'NEEDS_REVIEW';
    default:
      return 'IN_PROGRESS';
  }
}

/** یک ردیف فهرست «واریز به کارت» داشبورد (هر ردیف = سهم یک کارت) */
export interface AdminCardPayout {
  bankFee: number;
  payoutId: string | null;
  id: string;
  employee: { id: string; name: string; nationalCode: string };
  /** ریال */
  amount: number;
  maskedCard: string | null;
  status: CardRefundStatus;
  state: CardPayoutState;
  createdAt: string;
  completedAt: string | null;
}

export interface AdminCardPayoutPage {
  sumBankFee: number;
  items: AdminCardPayout[];
  total: number;
  /** جمع مبلغ همهٔ ردیف‌های فیلترشده (ریال) */
  sumAmount: number;
}

/** یک تراکنش کیف شخصی در داشبورد (فقط خواندن) */
export interface AdminPersonalTransaction {
  id: string;
  employee: { id: string; name: string; nationalCode: string };
  type: 'PURCHASE' | 'REFUND' | 'ADJUSTMENT' | 'TOPUP' | 'WITHDRAWAL';
  typeLabel: string;
  direction: 'credit' | 'debit';
  /** ریال */
  amount: number;
  note: string | null;
  storeName: string | null;
  intentId: string | null;
  gatewayPaymentId: string | null;
  gatewayRefundId: string | null;
  createdAt: string;
}

export interface AdminPersonalTransactionPage {
  items: AdminPersonalTransaction[];
  total: number;
}
