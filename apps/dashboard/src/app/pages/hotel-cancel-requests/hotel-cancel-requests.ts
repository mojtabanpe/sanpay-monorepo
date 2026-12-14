import { Component, computed, inject, signal } from '@angular/core';
import {
  AdminHotelCancelRequest,
  HOTEL_CANCEL_STATUS_LABELS,
  HotelCancelRequestStatus,
} from '@sanpay/models';
import { SanpayAmountInput } from '@sanpay/forms';
import { HlmAlertImports } from '@sanpay/ui/alert';
import { HlmBadgeImports } from '@sanpay/ui/badge';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmInputImports } from '@sanpay/ui/input';
import { HlmTableImports } from '@sanpay/ui/table';
import { HlmToggleGroupImports } from '@sanpay/ui/toggle-group';
import { AdminApiService, apiError } from '../../core/admin-api.service';
import { AdminAuthService } from '../../core/admin-auth.service';
import { ConfirmService } from '../../core/confirm';
import { fa, jalali, jalaliTime, toman } from '../../core/format';
import { notifyError } from '../../core/notifications';
import { HotelRefundPanel } from '../bookings/hotel-refund-panel';

type Filter = HotelCancelRequestStatus | '';

/**
 * «درخواست‌های کنسلی» هتل: کارمند کنسلی خواسته، پشتیبانی خودش با تأمین‌کننده
 * هماهنگ می‌کند (هیچ کنسلی خودکاری فرستاده نمی‌شود) و نتیجه را این‌جا ثبت می‌کند.
 * برای هتل‌یار تأیید از پنل استعلام و استرداد انجام می‌شود.
 */
@Component({
  selector: 'app-hotel-cancel-requests',
  imports: [
    SanpayAmountInput,
    HlmAlertImports,
    HotelRefundPanel,
    HlmBadgeImports,
    HlmButtonImports,
    HlmCardImports,
    HlmInputImports,
    HlmTableImports,
    HlmToggleGroupImports,
  ],
  templateUrl: './hotel-cancel-requests.html',
})
export class HotelCancelRequestsPage {
  private readonly api = inject(AdminApiService);
  private readonly auth = inject(AdminAuthService);
  private readonly confirm = inject(ConfirmService);

  protected readonly toman = toman;
  protected readonly fa = fa;
  protected readonly jalali = jalali;
  protected readonly jalaliTime = jalaliTime;
  protected readonly labels = HOTEL_CANCEL_STATUS_LABELS;
  protected readonly canWrite = computed(() =>
    this.auth.hasPermission('hotel-cancel-requests:write'),
  );

  protected readonly canInspect = computed(() =>
    this.auth.hasPermission('upg-review:read') || this.auth.hasPermission('bookings:read'),
  );
  protected readonly inspecting = signal<string | null>(null);
  protected readonly filter = signal<Filter>('PENDING');
  protected readonly rows = signal<AdminHotelCancelRequest[]>([]);
  protected readonly loading = signal(false);
  protected readonly busy = signal(false);
  protected readonly notice = signal<string | null>(null);
  /** مبلغ برگشتی ویرایش‌شده برای هر درخواست (پیش‌فرض: کل مبلغ) */
  private readonly refunds = signal<Record<string, string>>({});

  constructor() {
    void this.load();
  }

  protected setFilter(value: Filter): void {
    this.filter.set(value);
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.rows.set(
        await this.api.hotelCancelRequests(this.filter() || undefined),
      );
    } catch (caught) {
      notifyError(apiError(caught, 'خواندن درخواست‌های کنسلی ممکن نشد'));
    } finally {
      this.loading.set(false);
    }
  }

  protected refundOf(row: AdminHotelCancelRequest): string {
    return this.refunds()[row.id] ?? String(row.booking.amount);
  }

  protected setRefund(id: string, value: string): void {
    this.refunds.update((all) => ({ ...all, [id]: value }));
  }

  protected statusVariant(
    status: HotelCancelRequestStatus,
  ): 'default' | 'secondary' | 'destructive' {
    return status === 'APPROVED'
      ? 'default'
      : status === 'REJECTED'
        ? 'destructive'
        : 'secondary';
  }

  protected async approve(row: AdminHotelCancelRequest): Promise<void> {
    if (row.booking.provider === 'hy') return;
    const refund = Number(this.refundOf(row) || '0');
    if (!Number.isSafeInteger(refund) || refund > row.booking.amount) {
      notifyError('مبلغ برگشتی از مبلغ رزرو بیشتر است');
      return;
    }
    const penalty = row.booking.amount - refund;
    await this.run(
      async () => {
        const note = await this.confirm.askNote({
          title: 'تأیید کنسلی از سوی تأمین‌کننده',
          description: `${toman(refund)} به منابع پرداخت ${row.employee.name} برمی‌گردد${penalty > 0 ? ` و ${toman(penalty)} جریمهٔ کنسلی نزد ${row.booking.providerName} می‌ماند` : ''}. رزرو «کنسل شد» می‌شود و این کار برگشت‌پذیر نیست.`,
          action: 'تأیید و برگشت پول',
          note: {
            label: 'یادداشت (مثلاً شمارهٔ تأیید تأمین‌کننده)',
            minLength: 3,
          },
        });
        if (note === null) return null;
        return this.api.approveHotelCancel(row.id, { refund, note });
      },
      `کنسلی رزرو ${row.booking.referenceNo} تأیید و ${toman(refund)} برگشت داده شد.`,
    );
  }

  protected async reject(row: AdminHotelCancelRequest): Promise<void> {
    await this.run(async () => {
      const note = await this.confirm.askNote({
        title: 'رد کنسلی از سوی تأمین‌کننده',
        description:
          'رزرو قطعی می‌ماند، پولی جابه‌جا نمی‌شود و درخواست کارمند «باطل شد» نمایش داده می‌شود.',
        action: 'ثبت رد',
        destructive: true,
        note: { label: 'دلیل (به کارمند نمایش داده می‌شود)', minLength: 3 },
      });
      if (note === null) return null;
      return this.api.rejectHotelCancel(row.id, note);
    }, `درخواست کنسلی رزرو ${row.booking.referenceNo} باطل شد.`);
  }

  private async run(
    action: () => Promise<unknown>,
    done: string,
  ): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      if ((await action()) === null) return;
      this.notice.set(done);
      await this.load();
    } catch (caught) {
      notifyError(apiError(caught, 'ثبت تصمیم ممکن نشد'));
      await this.load();
    } finally {
      this.busy.set(false);
    }
  }
}
