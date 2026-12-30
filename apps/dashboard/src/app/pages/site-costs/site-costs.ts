import { notifyError } from '../../core/notifications';
import { Component, computed, inject, signal } from '@angular/core';
import { SanpayDatePickerWidth, isoToJalali, jalaliToIso } from '@sanpay/dates';
import {
  SITE_COST_PERIODS,
  SITE_COST_STATUSES,
  SiteCost,
  SiteCostPaymentStatus,
  SiteCostPeriod,
  SiteCostSummary,
} from '@sanpay/models';
import { HlmAlertImports } from '@sanpay/ui/alert';
import { HlmBadgeImports } from '@sanpay/ui/badge';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmDatePickerImports } from '@sanpay/ui/date-picker';
import { HlmDialogImports } from '@sanpay/ui/dialog';
import { HlmFieldImports } from '@sanpay/ui/field';
import { HlmInputImports } from '@sanpay/ui/input';
import { HlmSelectImports } from '@sanpay/ui/select';
import { HlmTableImports } from '@sanpay/ui/table';
import { HlmTextareaImports } from '@sanpay/ui/textarea';
import { HlmToggleGroupImports } from '@sanpay/ui/toggle-group';
import { JalaliDate } from '@spartan-ng/brain/date-time';
import { AdminApiService, apiError } from '../../core/admin-api.service';
import { ConfirmService } from '../../core/confirm';
import {
  SITE_COST_PERIOD_LABELS,
  SITE_COST_STATUS_LABELS,
  fa,
  jalali,
  jalaliTime,
  parseAmount,
  siteCostStatusVariant,
  toman,
} from '../../core/format';

interface CostForm {
  title: string;
  description: string;
  period: SiteCostPeriod;
  amount: string;
  workDateIso: string;
  note: string;
}

const EMPTY_FORM: CostForm = {
  title: '',
  description: '',
  period: 'WARRANTY',
  amount: '',
  workDateIso: '',
  note: '',
};

const EMPTY_SUMMARY: SiteCostSummary = {
  totalAmount: 0,
  paidAmount: 0,
  unpaidAmount: 0,
  count: 0,
};

/**
 * «هزینه‌های سایت» — کارهای پولی دورهٔ تضمین و پشتیبانی.
 * صفحه فقط برای SUPER_ADMIN باز می‌شود (محافظ مسیر) و API هم جز SUPER_ADMIN
 * به بقیه 403 می‌دهد.
 */
@Component({
  selector: 'app-site-costs',
  imports: [
    SanpayDatePickerWidth,
    HlmAlertImports,
    HlmBadgeImports,
    HlmButtonImports,
    HlmCardImports,
    HlmDatePickerImports,
    HlmDialogImports,
    HlmFieldImports,
    HlmInputImports,
    HlmSelectImports,
    HlmTableImports,
    HlmTextareaImports,
    HlmToggleGroupImports,
  ],
  templateUrl: './site-costs.html',
})
export class SiteCostsPage {
  private readonly api = inject(AdminApiService);
  private readonly confirm = inject(ConfirmService);

  protected readonly toman = toman;
  protected readonly fa = fa;
  protected readonly jalali = jalali;
  protected readonly jalaliTime = jalaliTime;
  protected readonly statusVariant = siteCostStatusVariant;
  protected readonly periodLabels = SITE_COST_PERIOD_LABELS;
  protected readonly statusLabels = SITE_COST_STATUS_LABELS;
  protected readonly periods = SITE_COST_PERIODS;
  protected readonly statuses = SITE_COST_STATUSES;

  protected readonly rows = signal<SiteCost[]>([]);
  protected readonly summary = signal<SiteCostSummary>(EMPTY_SUMMARY);
  protected readonly periodFilter = signal('');
  protected readonly statusFilter = signal('');
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly notice = signal<string | null>(null);

  // ─── فرم دیالوگ (ایجاد/ویرایش) ─────────────────────────────────────────
  protected readonly dialogOpen = signal<'open' | 'closed'>('closed');
  protected readonly editing = signal<SiteCost | null>(null);
  protected readonly form = signal<CostForm>({ ...EMPTY_FORM });
  protected readonly formWorkDate = computed(() =>
    this.form().workDateIso ? isoToJalali(this.form().workDateIso) : undefined,
  );

  constructor() {
    void this.load();
  }

  protected periodLabel(period: string): string {
    return this.periodLabels[period] ?? 'همهٔ دوره‌ها';
  }

  protected statusLabel(status: string): string {
    return this.statusLabels[status] ?? 'همهٔ وضعیت‌ها';
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    try {
      const response = await this.api.siteCosts({
        period: this.periodFilter() || undefined,
        status: this.statusFilter() || undefined,
      });
      this.rows.set(response.items);
      this.summary.set(response.summary);
    } catch (caught) {
      notifyError(apiError(caught, 'خواندن هزینه‌های سایت ممکن نشد'));
    } finally {
      this.loading.set(false);
    }
  }

  protected onPeriodChange(value: unknown): void {
    this.periodFilter.set(typeof value === 'string' ? value : '');
    void this.load();
  }

  protected onStatusChange(value: unknown): void {
    this.statusFilter.set(typeof value === 'string' ? value : '');
    void this.load();
  }

  protected clearFilters(): void {
    this.periodFilter.set('');
    this.statusFilter.set('');
    void this.load();
  }

  protected updateForm(field: keyof CostForm, value: string): void {
    this.form.update((form) => ({ ...form, [field]: value }));
  }

  protected onFormDateChange(date: JalaliDate | undefined): void {
    this.form.update((form) => ({
      ...form,
      workDateIso: date ? jalaliToIso(date) : '',
    }));
  }

  protected openCreate(): void {
    this.editing.set(null);
    this.form.set({ ...EMPTY_FORM });
    this.notice.set(null);
    this.dialogOpen.set('open');
  }

  protected openEdit(row: SiteCost): void {
    this.editing.set(row);
    this.form.set({
      title: row.title,
      description: row.description ?? '',
      period: row.period,
      amount: String(row.amount),
      workDateIso: row.workDate.slice(0, 10),
      note: row.note ?? '',
    });
    this.notice.set(null);
    this.dialogOpen.set('open');
  }

  protected closeDialog(): void {
    this.dialogOpen.set('closed');
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    const form = this.form();
    const title = form.title.trim();
    const amount = parseAmount(form.amount);
    if (!/\S/.test(title)) {
      notifyError('عنوان هزینه را وارد کنید');
      return;
    }
    if (!Number.isInteger(amount) || amount < 0) {
      notifyError('مبلغ باید یک عدد صحیح غیرمنفی (ریال) باشد');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.workDateIso)) {
      notifyError('تاریخ انجام کار را انتخاب کنید');
      return;
    }
    const payload = {
      title,
      description: form.description.trim() || undefined,
      period: form.period,
      amount,
      workDate: form.workDateIso,
      note: form.note.trim() || undefined,
    };
    this.saving.set(true);
    this.notice.set(null);
    try {
      const editing = this.editing();
      if (editing) {
        await this.api.updateSiteCost(editing.id, payload);
        this.notice.set('هزینهٔ سایت ویرایش شد.');
      } else {
        await this.api.createSiteCost(payload);
        this.notice.set('هزینهٔ سایت ثبت شد.');
      }
      this.dialogOpen.set('closed');
      await this.load();
    } catch (caught) {
      notifyError(apiError(caught, 'ذخیرهٔ هزینهٔ سایت ممکن نشد'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async toggleStatus(row: SiteCost): Promise<void> {
    if (this.saving()) return;
    const status: SiteCostPaymentStatus =
      row.status === 'PAID' ? 'UNPAID' : 'PAID';
    this.saving.set(true);
    try {
      await this.api.updateSiteCost(row.id, { status });
      this.notice.set(
        status === 'PAID'
          ? 'وضعیت به «پرداخت‌شده» تغییر کرد.'
          : 'وضعیت به «پرداخت‌نشده» برگشت.',
      );
      await this.load();
    } catch (caught) {
      notifyError(apiError(caught, 'تغییر وضعیت پرداخت ممکن نشد'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async remove(row: SiteCost): Promise<void> {
    const confirmed = await this.confirm.ask({
      title: 'حذف هزینهٔ سایت',
      description: `«${row.title}» حذف شود؟ این عمل در دفتر ثبت (Audit Log) می‌ماند و برگشت‌ناپذیر است.`,
      action: 'حذف',
      destructive: true,
    });
    if (!confirmed) return;
    this.saving.set(true);
    try {
      await this.api.deleteSiteCost(row.id);
      this.notice.set('هزینهٔ سایت حذف شد.');
      await this.load();
    } catch (caught) {
      notifyError(apiError(caught, 'حذف هزینهٔ سایت ممکن نشد'));
    } finally {
      this.saving.set(false);
    }
  }
}
