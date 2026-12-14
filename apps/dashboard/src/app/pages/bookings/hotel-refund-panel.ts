import {
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  effect,
  untracked,
} from '@angular/core';
import { HotelRefundPreview, HotelRefundResult } from '@sanpay/models';
import { HlmAlertImports } from '@sanpay/ui/alert';
import { HlmBadgeImports } from '@sanpay/ui/badge';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmTableImports } from '@sanpay/ui/table';
import { AdminApiService, apiError } from '../../core/admin-api.service';
import { AdminAuthService } from '../../core/admin-auth.service';
import {
  BOOKING_STATUS_LABELS,
  fa,
  jalali,
  jalaliTime,
  toman,
} from '../../core/format';
import { notifyError } from '../../core/notifications';

const PROVIDER_RESULT: Record<string, string> = {
  ok: 'تطبیق قطعی با رزرو',
  unsupported: 'شناسهٔ هتل‌یار ندارد',
  'not-found': 'در هتل‌یار پیدا نشد',
  mismatch: 'مغایرت شناسه',
  error: 'خطای استعلام',
};

const DECISION: Record<string, string> = {
  none: 'لغو اعلام نشده',
  refund: 'لغو با مبلغ قطعی',
  review: 'لغو با مبلغ نامعلوم',
};

const ACTION_RESULT: Record<string, string> = {
  STARTED: 'در حال اجرا',
  APPLIED: 'انجام شد',
  DUPLICATE: 'تکراری — بدون اثر',
  FAILED: 'ناموفق — بدون جابه‌جایی پول',
};

/**
 * استعلام وضعیت هتل‌یار و استرداد یک رزرو. محاسبه کاملاً سمت سرور است؛ این
 * پنل فقط پیش‌نمایش را نشان می‌دهد و اثر انگشت همان پیش‌نمایش را برای اجرا
 * برمی‌گرداند.
 */
@Component({
  selector: 'app-hotel-refund-panel',
  imports: [
    HlmAlertImports,
    HlmBadgeImports,
    HlmButtonImports,
    HlmCardImports,
    HlmTableImports,
  ],
  templateUrl: './hotel-refund-panel.html',
})
export class HotelRefundPanel {
  private readonly api = inject(AdminApiService);
  private readonly auth = inject(AdminAuthService);

  /** شمارهٔ پیگیری یا شناسهٔ رزرو هتل‌یار */
  readonly reference = input.required<string>();
  readonly closed = output<void>();
  /** بعد از اجرای استرداد — فهرست رزروها تازه شود */
  readonly changed = output<void>();

  protected readonly fa = fa;
  protected readonly jalali = jalali;
  protected readonly jalaliTime = jalaliTime;
  protected readonly statusLabels = BOOKING_STATUS_LABELS;
  protected readonly providerResult = PROVIDER_RESULT;
  protected readonly decisionLabels = DECISION;
  protected readonly actionResult = ACTION_RESULT;

  protected readonly preview = signal<HotelRefundPreview | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  /** مرحلهٔ تأیید صریح پیش از اجرا */
  protected readonly confirming = signal(false);
  protected readonly running = signal(false);
  protected readonly result = signal<HotelRefundResult | null>(null);
  /** پیام توقف وقتی سرور به‌خاطر تغییر وضعیت اجرا را نپذیرفت */
  protected readonly stale = signal<string | null>(null);

  protected readonly canWrite = computed(() =>
    this.auth.hasPermission('upg-review:write'),
  );

  constructor() {
    effect(() => {
      const ref = this.reference();
      untracked(() => void this.load(ref));
    });
  }

  /** مبلغ ریالی رشته‌ای (BigInt سرور) */
  protected rial(value: string | null | undefined): string {
    return value === null || value === undefined ? '—' : toman(Number(value));
  }

  protected kindLabel(kind: 'welfare' | 'cash'): string {
    return kind === 'cash' ? 'کیف نقدی (سهم درگاه)' : 'کیف رفاهی';
  }

  protected async load(ref = this.reference()): Promise<void> {
    const trimmed = ref.trim();
    if (!trimmed) return;
    this.loading.set(true);
    this.error.set(null);
    this.confirming.set(false);
    try {
      this.preview.set(await this.api.hotelRefundPreview(trimmed));
    } catch (caught) {
      this.preview.set(null);
      this.error.set(apiError(caught, 'استعلام ممکن نشد'));
    } finally {
      this.loading.set(false);
    }
  }

  protected async refresh(): Promise<void> {
    this.result.set(null);
    this.stale.set(null);
    await this.load();
  }

  protected startConfirm(): void {
    this.result.set(null);
    this.stale.set(null);
    this.confirming.set(true);
  }

  protected async execute(): Promise<void> {
    const preview = this.preview();
    if (!preview || !preview.allowed || this.running()) return;
    this.running.set(true);
    try {
      const result = await this.api.hotelRefund(
        preview.booking.referenceNo,
        preview.fingerprint,
      );
      this.result.set(result);
      this.preview.set(result.preview);
      if (result.outcome === 'failed') notifyError(result.message);
      this.changed.emit();
    } catch (caught) {
      // 409: وضعیت/مبالغ عوض شده — اجرا متوقف، پیش‌نمایش تازه نمایش داده می‌شود
      const fresh = (caught as { error?: { preview?: HotelRefundPreview } })
        ?.error?.preview;
      if (fresh) {
        this.preview.set(fresh);
        this.stale.set(apiError(caught, 'وضعیت تغییر کرده است'));
      } else {
        notifyError(apiError(caught, 'اجرای استرداد ممکن نشد'));
      }
    } finally {
      this.running.set(false);
      this.confirming.set(false);
    }
  }
}
