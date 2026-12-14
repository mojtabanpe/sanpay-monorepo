import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { AuthService } from '@sanpay/applets/auth';
import {
  isIdentityMismatch,
  isOtpDailyLimit,
  LoginPage,
} from './pages/login/login';

const MISMATCH = new HttpErrorResponse({
  status: 422,
  error: {
    statusCode: 422,
    code: 'OTP_IDENTITY_MISMATCH',
    message:
      'شماره موبایل و کد ملی با اطلاعات ثبت‌شده مطابقت ندارند. لطفاً با پشتیبانی تماس بگیرید.',
  },
});

const DAILY_LIMIT = new HttpErrorResponse({
  status: 429,
  error: {
    statusCode: 429,
    code: 'OTP_DAILY_LIMIT',
    message:
      'به سقف روزانهٔ ارسال کد رسیده‌اید. لطفاً فردا دوباره تلاش کنید یا با پشتیبانی تماس بگیرید.',
  },
});

describe('employee OTP identity check (login page)', () => {
  // stub ساده به‌جای vi.fn: ردیابی نتیجهٔ vi.fn برای promise ردشده خطای کاذب در گزارش می‌سازد
  const calls: [string, string][] = [];
  let respond: () => Promise<unknown> = async () => ({});
  const requestOtp = (nationalCode: string, phone: string) => {
    calls.push([nationalCode, phone]);
    return respond();
  };

  function render() {
    TestBed.configureTestingModule({
      imports: [LoginPage],
      providers: [
        { provide: AuthService, useValue: { requestOtp } },
        { provide: Router, useValue: { navigateByUrl: vi.fn() } },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap({}) } },
        },
      ],
    });
    const fixture = TestBed.createComponent(LoginPage);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const otpTab = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('OTP'),
    ) as HTMLButtonElement;
    otpTab.click();
    fixture.detectChanges();
    return { fixture, el };
  }

  async function submit(
    fixture: ReturnType<typeof render>['fixture'],
    national: string,
    phone: string,
  ) {
    const el: HTMLElement = fixture.nativeElement;
    (el.querySelector('#otp-national-code') as HTMLInputElement).value =
      national;
    (el.querySelector('#otp-phone') as HTMLInputElement).value = phone;
    // همان متدی که دکمهٔ «ارسال کد ورود» صدا می‌زند؛ مستقیم await می‌شود تا پایانش قطعی باشد
    await (
      fixture.componentInstance as unknown as {
        requestOtp(a: HTMLInputElement, b: HTMLInputElement): Promise<void>;
      }
    ).requestOtp(
      el.querySelector('#otp-national-code') as HTMLInputElement,
      el.querySelector('#otp-phone') as HTMLInputElement,
    );
    fixture.detectChanges();
  }

  beforeEach(() => {
    calls.length = 0;
  });

  it('mismatch keeps the identity form and shows the fixed message + support tel', async () => {
    respond = async () => {
      throw MISMATCH;
    };
    const { fixture, el } = render();
    await submit(fixture, '۰۰۱۲۳۴۵۶۷۸', '۰۹۱۲۰۰۰۰۰۰۱');

    expect(calls).toEqual([['0012345678', '09120000001']]);
    const box = el.querySelector('[data-testid="otp-identity-mismatch"]');
    expect(box?.textContent).toContain(
      'شماره موبایل و کد ملی با اطلاعات ثبت‌شده مطابقت ندارند. لطفاً با پشتیبانی تماس بگیرید.',
    );
    expect(box?.textContent).toContain('۸ تا ۲۱');
    const tel = box?.querySelector('a') as HTMLAnchorElement;
    expect(tel.getAttribute('href')).toBe('tel:+989131786770');
    expect(tel.textContent?.trim()).toBe('۰۹۱۳۱۷۸۶۷۷۰');
    // هنوز در فرم هویت؛ به مرحلهٔ کد نرفته
    expect(el.querySelector('#otp-national-code')).not.toBeNull();
    expect(el.querySelector('#otp-code')).toBeNull();
  });

  it('match moves to the code step', async () => {
    respond = async () => ({
      sent: true,
      expiresInSeconds: 120,
      retryAfterSeconds: 60,
    });
    const { fixture, el } = render();
    await submit(fixture, '0012345678', '09120000001');
    expect(el.querySelector('#otp-code')).not.toBeNull();
    expect(
      el.querySelector('[data-testid="otp-identity-mismatch"]'),
    ).toBeNull();
  });

  it('server/SMS errors are never shown as a mismatch', async () => {
    respond = async () => {
      throw new HttpErrorResponse({ status: 503, error: null });
    };
    const { fixture, el } = render();
    await submit(fixture, '0012345678', '09120000001');
    expect(
      el.querySelector('[data-testid="otp-identity-mismatch"]'),
    ).toBeNull();
    expect(el.textContent).toContain('خطای 503');
    expect(el.querySelector('#otp-national-code')).not.toBeNull();
  });

  it('only a 422 with the mismatch code counts', () => {
    expect(isIdentityMismatch(MISMATCH)).toBe(true);
    expect(
      isIdentityMismatch(new HttpErrorResponse({ status: 422, error: {} })),
    ).toBe(false);
    expect(
      isIdentityMismatch(
        new HttpErrorResponse({
          status: 500,
          error: { code: 'OTP_IDENTITY_MISMATCH' },
        }),
      ),
    ).toBe(false);
    expect(isIdentityMismatch(new Error('x'))).toBe(false);
  });

  it('daily limit keeps the identity form and shows the cap message + support tel', async () => {
    respond = async () => {
      throw DAILY_LIMIT;
    };
    const { fixture, el } = render();
    await submit(fixture, '0012345678', '09120000001');
    const box = el.querySelector('[data-testid="otp-daily-limit"]');
    expect(box?.textContent?.replace(/\s+/g, ' ')).toContain(
      'به سقف روزانهٔ ارسال کد رسیده‌اید. لطفاً فردا دوباره تلاش کنید یا با پشتیبانی تماس بگیرید.',
    );
    const tel = box?.querySelector('a') as HTMLAnchorElement;
    expect(tel.getAttribute('href')).toBe('tel:+989131786770');
    expect(tel.textContent?.trim()).toBe('۰۹۱۳۱۷۸۶۷۷۰');
    expect(
      el.querySelector('[data-testid="otp-identity-mismatch"]'),
    ).toBeNull();
    expect(el.querySelector('#otp-code')).toBeNull();
  });

  it('a plain 429 (cooldown) still moves to the code step, not the cap box', async () => {
    respond = async () => {
      throw new HttpErrorResponse({
        status: 429,
        error: { message: 'لطفاً کمی صبر کنید' },
      });
    };
    const { fixture, el } = render();
    await submit(fixture, '0012345678', '09120000001');
    expect(el.querySelector('[data-testid="otp-daily-limit"]')).toBeNull();
    expect(el.querySelector('#otp-code')).not.toBeNull();
    expect(isOtpDailyLimit(DAILY_LIMIT)).toBe(true);
    expect(
      isOtpDailyLimit(new HttpErrorResponse({ status: 429, error: {} })),
    ).toBe(false);
  });
});
