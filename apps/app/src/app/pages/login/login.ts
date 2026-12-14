import { version } from '../../../../../../package.json';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, DOCUMENT, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '@sanpay/applets/auth';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmInputImports } from '@sanpay/ui/input';
import { HlmLabelImports } from '@sanpay/ui/label';
import { HlmSeparatorImports } from '@sanpay/ui/separator';

type LoginMode = 'password' | 'otp';
type OtpStep = 'identity' | 'code' | 'setPassword';

function toEnglishDigits(value: string): string {
  return value
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
}

/** فقط پاسخ ۴۲۲ با کد مشخص مغایرت است؛ خطای شبکه/سرور/پیامک هرگز مغایرت نشان داده نمی‌شود */
export function isIdentityMismatch(caught: unknown): boolean {
  return (
    caught instanceof HttpErrorResponse &&
    caught.status === 422 &&
    caught.error?.code === 'OTP_IDENTITY_MISMATCH'
  );
}

/** سقف روزانهٔ ارسال کد (۴۲۹ با کد OTP_DAILY_LIMIT) — با ۴۲۹ عادیِ cooldown فرق دارد */
export function isOtpDailyLimit(caught: unknown): boolean {
  return (
    caught instanceof HttpErrorResponse &&
    caught.status === 429 &&
    caught.error?.code === 'OTP_DAILY_LIMIT'
  );
}

@Component({
  selector: 'app-login',
  imports: [
    HlmButtonImports,
    HlmCardImports,
    HlmInputImports,
    HlmLabelImports,
    HlmSeparatorImports,
  ],
  templateUrl: './login.html',
})
export class LoginPage {
  protected readonly appVersion = version;

  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly showEnamad = ['sanpayco.com', 'www.sanpayco.com'].includes(
    inject(DOCUMENT).location?.hostname ?? '',
  );
  protected readonly showIranEnamad = ['sanpai.ir', 'www.sanpai.ir'].includes(
    inject(DOCUMENT).location?.hostname ?? '',
  );
  protected readonly storeLoginUrl = this.showIranEnamad
    ? 'https://store.sanpai.ir/login'
    : 'https://store.sanpayco.com/login';

  protected readonly mode = signal<LoginMode>('password');
  protected readonly otpStep = signal<OtpStep>('identity');
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  /** مغایرت کد ملی/موبایل یا سقف روزانهٔ کد — پیام ثابت + تماس با پشتیبانی */
  protected readonly supportAlert = signal<'mismatch' | 'daily-limit' | null>(
    null,
  );
  protected readonly enamadImageFailed = signal(false);
  protected readonly otpNationalCode = signal('');
  protected readonly otpPhone = signal('');

  protected setMode(mode: LoginMode): void {
    this.mode.set(mode);
    this.error.set(null);
    this.notice.set(null);
    this.supportAlert.set(null);
  }

  protected async passwordLogin(
    phoneEl: HTMLInputElement,
    passwordEl: HTMLInputElement,
  ): Promise<void> {
    if (this.loading()) return;
    const phone = toEnglishDigits(phoneEl.value.trim());
    if (!/^09\d{9}$/.test(phone)) {
      this.error.set('شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود.');
      return;
    }
    if (!passwordEl.value) {
      this.error.set('رمز عبور را وارد کنید.');
      return;
    }
    await this.run(async () => {
      await this.auth.login(phone, passwordEl.value);
      await this.afterLogin();
    });
  }

  protected async requestOtp(
    nationalCodeEl: HTMLInputElement,
    phoneEl: HTMLInputElement,
  ): Promise<void> {
    const nationalCode = toEnglishDigits(nationalCodeEl.value.trim());
    const phone = toEnglishDigits(phoneEl.value.trim());
    if (!/^\d{10}$/.test(nationalCode) || !/^09\d{9}$/.test(phone)) {
      this.error.set('کد ملی ۱۰ رقمی و شماره موبایل ۱۱ رقمی معتبر وارد کنید.');
      return;
    }
    await this.run(async () => {
      try {
        const response = await this.auth.requestOtp(nationalCode, phone);
        this.showOtpCodeStep(
          nationalCode,
          phone,
          response.message ?? 'کد ورود به شماره موبایل شما پیامک شد.',
        );
      } catch (caught) {
        if (isIdentityMismatch(caught)) {
          this.supportAlert.set('mismatch');
          return;
        }
        if (isOtpDailyLimit(caught)) {
          this.supportAlert.set('daily-limit');
          return;
        }
        if (caught instanceof HttpErrorResponse && caught.status === 429) {
          this.showOtpCodeStep(nationalCode, phone, this.apiError(caught));
          return;
        }
        throw caught;
      }
    });
  }

  protected async verifyOtp(codeEl: HTMLInputElement): Promise<void> {
    const code = toEnglishDigits(codeEl.value.trim());
    if (!/^\d{6}$/.test(code)) {
      this.error.set('کد ۶ رقمی پیامک‌شده را وارد کنید.');
      return;
    }
    await this.run(async () => {
      const response = await this.auth.verifyOtp(
        this.otpNationalCode(),
        this.otpPhone(),
        code,
      );
      if (response.requiresPasswordSetup) {
        this.otpStep.set('setPassword');
        this.notice.set('برای ورودهای بعدی یک رمز عبور تعیین کنید.');
      } else {
        await this.afterLogin();
      }
    });
  }

  /** برگشت به صفحه‌ای که قبل از ورود خواسته شده بود — فقط مسیر داخلی */
  private async afterLogin(): Promise<void> {
    const target = this.route.snapshot.queryParamMap.get('returnUrl');
    const safe = target && target.startsWith('/') && !target.startsWith('//');
    await this.router.navigateByUrl(safe ? target : '/home');
  }

  protected async setInitialPassword(
    passwordEl: HTMLInputElement,
    confirmEl: HTMLInputElement,
  ): Promise<void> {
    if (passwordEl.value.length < 8) {
      this.error.set('رمز عبور باید حداقل ۸ کاراکتر باشد.');
      return;
    }
    if (passwordEl.value !== confirmEl.value) {
      this.error.set('تکرار رمز عبور با رمز انتخابی یکسان نیست.');
      return;
    }
    await this.run(async () => {
      await this.auth.setInitialPassword(passwordEl.value);
      await this.afterLogin();
    });
  }

  protected editIdentity(): void {
    this.otpStep.set('identity');
    this.supportAlert.set(null);
    this.notice.set(null);
    this.error.set(null);
  }

  private showOtpCodeStep(
    nationalCode: string,
    phone: string,
    notice: string,
  ): void {
    this.otpNationalCode.set(nationalCode);
    this.otpPhone.set(phone);
    this.otpStep.set('code');
    this.notice.set(notice);
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set(null);
    this.supportAlert.set(null);
    try {
      await action();
    } catch (caught) {
      this.error.set(this.apiError(caught));
    } finally {
      this.loading.set(false);
    }
  }

  private apiError(caught: unknown): string {
    if (caught instanceof HttpErrorResponse) {
      const message = caught.error?.message;
      if (typeof message === 'string') return message;
      if (Array.isArray(message) && typeof message[0] === 'string') {
        return message[0];
      }
      // status 0 = درخواست اصلاً به سرور نرسید (اینترنت، فیلترینگ، DNS)؛
      // 502/503/504 = nginx بالا است ولی API پاسخ نمی‌دهد. کد وضعیت در پیام
      // می‌آید تا گزارش کاربر بگوید مشکل کدام سمت است.
      if (caught.status === 0) {
        return 'اتصال به اینترنت یا سرور برقرار نشد؛ اینترنت گوشی را بررسی و دوباره تلاش کنید.';
      }
      if (caught.status >= 500) {
        return `سرور موقتاً در دسترس نیست (خطای ${caught.status})؛ چند دقیقهٔ دیگر دوباره تلاش کنید.`;
      }
      return `درخواست انجام نشد (خطای ${caught.status})؛ دوباره تلاش کنید.`;
    }
    return 'ارتباط با سرور برقرار نشد؛ دوباره تلاش کنید.';
  }
}
