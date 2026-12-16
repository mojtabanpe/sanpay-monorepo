import { notifyError } from '../../core/notifications';
import { Component, computed, inject, signal } from '@angular/core';
import { HlmAlertImports } from '@sanpay/ui/alert';
import { HlmBadgeImports } from '@sanpay/ui/badge';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmFieldImports } from '@sanpay/ui/field';
import { HlmInputImports } from '@sanpay/ui/input';
import {
  AdminApiService,
  AdminTestSmsResult,
  apiError,
} from '../../core/admin-api.service';
import { AdminAuthService } from '../../core/admin-auth.service';
import { ADMIN_ROLE_LABELS, jalaliTime } from '../../core/format';

/** تبدیل ارقام فارسی و عربی به انگلیسی و حذف فاصله‌ها */
function normalizeMobile(raw: string): string {
  return raw
    .trim()
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, '');
}

/** حساب کاربری مدیر: مشخصات، تغییر رمز و تست ارسال پیامک */
@Component({
  selector: 'app-settings',
  imports: [
    HlmAlertImports,
    HlmBadgeImports,
    HlmButtonImports,
    HlmCardImports,
    HlmFieldImports,
    HlmInputImports,
  ],
  templateUrl: './settings.html',
})
export class SettingsPage {
  private readonly auth = inject(AdminAuthService);
  private readonly api = inject(AdminApiService);

  protected readonly profile = this.auth.profile;
  protected readonly roleLabels = ADMIN_ROLE_LABELS;
  protected readonly jalaliTime = jalaliTime;

  protected readonly canTestSms = computed(() => {
    const role = this.profile()?.role;
    return role === 'SUPER_ADMIN' || role === 'ADMIN';
  });

  protected readonly current = signal('');
  protected readonly next = signal('');
  protected readonly repeat = signal('');
  protected readonly saving = signal(false);
  protected readonly notice = signal<string | null>(null);

  protected readonly testPhone = signal('');
  protected readonly sendingSms = signal(false);
  protected readonly smsResult = signal<AdminTestSmsResult | null>(null);
  protected readonly smsError = signal<string | null>(null);

  protected async submit(): Promise<void> {
    if (this.saving()) return;
    this.notice.set(null);

    if (this.next().length < 8) {
      notifyError('رمز جدید باید حداقل ۸ نویسه باشد');
      return;
    }
    if (this.next() !== this.repeat()) {
      notifyError('تکرار رمز جدید یکی نیست');
      return;
    }

    this.saving.set(true);
    try {
      await this.auth.changePassword(this.current(), this.next());
      this.current.set('');
      this.next.set('');
      this.repeat.set('');
      this.notice.set('رمز عبور تغییر کرد.');
    } catch (caught) {
      notifyError(apiError(caught, 'تغییر رمز ممکن نشد'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async sendTestSms(): Promise<void> {
    if (this.sendingSms()) return;
    this.smsResult.set(null);
    this.smsError.set(null);

    const phone = normalizeMobile(this.testPhone());
    if (!/^09\d{9}$/.test(phone)) {
      const msg = 'شماره موبایل باید ۱۱ رقم و با 09 شروع شود';
      this.smsError.set(msg);
      notifyError(msg);
      return;
    }

    this.sendingSms.set(true);
    try {
      const result = await this.api.sendTestSms(phone);
      this.smsResult.set(result);
    } catch (caught) {
      const msg = apiError(caught, 'ارسال پیامک تستی ممکن نشد');
      this.smsError.set(msg);
      notifyError(msg);
    } finally {
      this.sendingSms.set(false);
    }
  }
}
