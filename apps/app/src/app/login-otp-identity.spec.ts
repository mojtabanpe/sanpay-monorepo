import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { AuthService } from '@sanpay/applets/auth';
import { isIdentityMismatch, LoginPage } from './pages/login/login';

const MISMATCH = new HttpErrorResponse({
  status: 422,
  error: {
    statusCode: 422,
    code: 'OTP_IDENTITY_MISMATCH',
    message:
      'شماره موبایل و کد ملی با اطلاعات ثبت‌شده مطابقت ندارند. لطفاً با پشتیبانی تماس بگیرید.',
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
});
