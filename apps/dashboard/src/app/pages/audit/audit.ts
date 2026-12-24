import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { ADMIN_PERMISSION_GROUPS } from '@sanpay/models';
import {
  ADMIN_ROLE_LABELS,
  BOOKING_STATUS_LABELS,
  GATEWAY_PAYMENT_STATUS_LABELS,
  WALLET_KIND_LABELS,
  ORGANIZATIONAL_RANK_LABELS,
  fa,
  jalaliTime,
} from '../../core/format';

type Snapshot = Record<string, string | string[] | boolean | number | null>;
interface Entry {
  id: string;
  createdAt: string;
  actorName: string;
  actorAdminId: string;
  actorRole: string;
  operation: string;
  action: string;
  entityType: string;
  entityLabel: string;
  entityId: string;
  before: Snapshot | null;
  after: Snapshot | null;
  ip: string | null;
  userAgent: string | null;
  requestId: string;
}
const entities: Record<string, string> = {
  GdsWebhookEvent: 'همگام‌سازی رزرو',
  Admin: 'مدیر',
  Company: 'شرکت',
  Employee: 'کارمند',
  WalletDefinition: 'کیف پول',
  WalletAllocation: 'تخصیص اعتبار',
  WalletDefinitionStore: 'اتصال فروشگاه به کیف پول',
  Store: 'فروشگاه',
  Transaction: 'تراکنش',
  Payment: 'پرداخت',
  PaymentIntent: 'درخواست پرداخت',
  MerchantPaymentIntent: 'درخواست خرید',
  GatewayPayment: 'پرداخت بانکی',
  GatewayRefund: 'استرداد بانکی',
  GatewayReview: 'بازبینی بانکی',
  HotelBooking: 'رزرو هتل',
  HotelCancelRequest: 'درخواست لغو',
  HotelRefundAction: 'استرداد هتل',
  FlightBooking: 'رزرو پرواز',
  SettlementBatch: 'دسته تسویه',
  SettlementItem: 'ردیف تسویه',
  TestSms: 'پیامک آزمایشی',
  SettlementPreview: 'پیش‌نمایش تسویه',
  PaymentInquiry: 'استعلام پرداخت',
  RefundInquiry: 'استعلام استرداد',
};
const labels: Record<string, string> = {
  ...entities,
  ...ADMIN_ROLE_LABELS,
  ...BOOKING_STATUS_LABELS,
  ...GATEWAY_PAYMENT_STATUS_LABELS,
  ...WALLET_KIND_LABELS,
  ...ORGANIZATIONAL_RANK_LABELS,
  CREATE: 'ایجاد',
  UPDATE: 'ویرایش',
  DELETE: 'حذف',
  create: 'ایجاد',
  remove: 'حذف',
  update: 'ویرایش',
  login: 'ورود',
  changePassword: 'تغییر رمز',
  resetPassword: 'بازنشانی رمز',
  testSms: 'پیامک آزمایشی',
  import: 'ورود گروهی',
  setAvatar: 'ثبت تصویر',
  removeAvatar: 'حذف تصویر',
  addAllocation: 'تخصیص اعتبار',
  topUp: 'شارژ',
  adjust: 'اصلاح موجودی',
  bulkAllocate: 'تخصیص گروهی',
  run: 'اجرای تسویه',
  reconcile: 'تطبیق تسویه',
  resume: 'ادامهٔ تسویه',
  retry: 'تلاش مجدد',
  reviewPayment: 'بازبینی پرداخت',
  reviewRefund: 'بازبینی استرداد',
  inquirePayment: 'استعلام پرداخت',
  inquireRefund: 'استعلام استرداد',
  sync: 'همگام‌سازی',
  resolve: 'تعیین تکلیف استرداد',
  approve: 'تأیید لغو',
  reject: 'رد لغو',
  refund: 'استرداد',
  preview: 'پیش‌نمایش',
  previewMany: 'پیش‌نمایش گروهی',
  contactChanged: 'تغییر اطلاعات تماس و مکان',
  identityChanged: 'تغییر مشخصات فردی',
  bankChanged: 'تغییر مشخصات بانکی',
  imageChanged: 'تغییر تصویر',
  descriptionChanged: 'تغییر توضیحات',
  categoryChanged: 'تغییر دسته‌بندی',
  name: 'عنوان',
  isActive: 'فعال',
  role: 'نقش',
  permissions: 'مجوزها',
  organizationalRank: 'سمت',
  companyId: 'شناسه شرکت',
  definitionId: 'شناسه کیف پول',
  storeId: 'شناسه فروشگاه',
  employeeId: 'شناسه کارمند',
  allocationId: 'شناسه تخصیص',
  intentId: 'شناسه درخواست',
  paymentId: 'شناسه پرداخت',
  gatewayPaymentId: 'شناسه پرداخت بانکی',
  gatewayRefundId: 'شناسه استرداد بانکی',
  bookingId: 'شناسه رزرو',
  batchId: 'شناسه دسته',
  settlementItemId: 'شناسه ردیف تسویه',
  deletedAt: 'زمان حذف',
  expiresAt: 'انقضا',
  kind: 'نوع اعتبار',
  defaultCap: 'سقف پیش‌فرض',
  cap: 'سقف',
  spent: 'مصرف',
  amount: 'مبلغ',
  type: 'نوع',
  status: 'وضعیت',
  action: 'اقدام',
  fromStatus: 'وضعیت پیشین',
  result: 'نتیجه',
  refundAmount: 'مبلغ استرداد',
  refundedAmount: 'مبلغ برگشتی',
  refunded: 'برگشتی',
  plannedRefund: 'استرداد پیش‌بینی‌شده',
  bankFee: 'کارمزد بانکی',
  penalty: 'جریمه',
  cancellationFee: 'هزینه لغو',
  settledAt: 'زمان تسویه',
  itemCount: 'تعداد',
  totalAmount: 'جمع مبلغ',
  refundReviewRequired: 'نیاز به بررسی',
  purpose: 'موضوع',
  gatewayAmount: 'سهم پرداخت بانکی',
  hasAvatar: 'دارای تصویر',
  PERSONAL: 'شخصی',
  SUCCEEDED: 'موفق',
  COMPLETED: 'تکمیل‌شده',
  APPROVED: 'تأییدشده',
  STORE: 'فروشگاه',
  FLIGHT: 'پرواز',
  HOTEL: 'هتل',
  REFUND: 'استرداد',
  PURCHASE: 'خرید',
  TOPUP: 'شارژ',
  ADJUSTMENT: 'اصلاح',
  WITHDRAWAL: 'برداشت',
  PROCESSING: 'در حال پردازش',
  SUBMITTED: 'ارسال‌شده',
  SUBMITTING: 'در حال ارسال',
  BUILDING: 'در حال آماده‌سازی',
  PARTIAL_FAILED: 'بخشی ناموفق',
  DENIED: 'ردشده',
  STARTED: 'آغازشده',
  APPLIED: 'اعمال‌شده',
  DUPLICATE: 'تکراری',
  HOLD: 'رزرو موقت',
  AWAITING_PAYMENT: 'در انتظار پرداخت',
  AWAITING_GATEWAY: 'در انتظار بانک',
  CANCELING: 'در حال لغو',
  MODIFYING: 'در حال تغییر',
  PAYMENT_VERIFIED: 'تأیید پرداخت',
  PAYMENT_FAILED: 'پرداخت ناموفق',
  REFUND_SUCCEEDED: 'استرداد موفق',
  REFUND_FAILED: 'استرداد ناموفق',
  USED: 'استفاده‌شده',
  REVIEW: 'در حال بررسی',
};

@Component({
  selector: 'app-audit',
  imports: [FormsModule],
  templateUrl: './audit.html',
  styleUrl: './audit.css',
})
export class AuditPage {
  private readonly http = inject(HttpClient);
  readonly rows = signal<Entry[]>([]);
  readonly total = signal(0);
  readonly page = signal(1);
  readonly busy = signal(false);
  readonly error = signal(false);
  readonly types = Object.keys(entities);
  readonly fa = fa;
  readonly time = jalaliTime;
  readonly size = 25;
  filters = {
    actor: '',
    entityType: '',
    operation: '',
    from: '',
    to: '',
    q: '',
  };
  private applied = { ...this.filters };
  constructor() {
    void this.load(1);
  }
  label(key: string) {
    return Object.prototype.hasOwnProperty.call(labels, key)
      ? labels[key]
      : 'سایر';
  }
  fields(row: Entry) {
    return Object.keys({ ...row.before, ...row.after });
  }
  display(key: string, s: Snapshot | null) {
    const value = s?.[key];
    if (value == null) return '—';
    if (typeof value === 'boolean') return value ? 'بله' : 'خیر';
    if (typeof value === 'number') return fa(value);
    if (Array.isArray(value))
      return (
        value
          .map((p) => {
            const [resource, access] = p.split(':');
            const group = ADMIN_PERMISSION_GROUPS.find(
              (g) => g.resource === resource,
            );
            return group
              ? group.label +
                  ' (' +
                  (access === 'write' ? 'ویرایش' : 'مشاهده') +
                  ')'
              : 'سایر';
          })
          .join('، ') || 'بدون مجوز'
      );
    if (key.endsWith('At')) return jalaliTime(value);
    return key.endsWith('Id') || key === 'name' ? value : this.label(value);
  }
  async load(page: number, apply = false) {
    if (this.busy()) return;
    if (apply) this.applied = { ...this.filters };
    this.busy.set(true);
    this.error.set(false);
    const { from, to, ...filters } = this.applied;
    try {
      const result = await firstValueFrom(
        this.http.get<{ items: Entry[]; total: number }>(
          '/api/admin/audit-logs',
          {
            params: {
              ...filters,
              page,
              pageSize: this.size,
              from: from ? from + 'T00:00:00+03:30' : '',
              to: to ? to + 'T23:59:59.999+03:30' : '',
            },
          },
        ),
      );
      this.rows.set(result.items);
      this.total.set(result.total);
      this.page.set(page);
    } catch {
      this.rows.set([]);
      this.total.set(0);
      this.error.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
