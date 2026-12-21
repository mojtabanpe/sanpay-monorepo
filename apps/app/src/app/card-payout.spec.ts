import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from '@sanpay/applets/auth';
import { CardRefundPreview, CardRefundSummary } from '@sanpay/models';
import { of, throwError } from 'rxjs';

// `@sanpay/applets/profile` is lazy-loaded in app.routes; load the profile home
// page through the applet's routes, the same way production does.
async function loadProfile() {
  const { ProfileService, profileRoutes } =
    await import('@sanpay/applets/profile');
  const home = profileRoutes.find((route) => route.path === '');
  if (!home?.loadComponent) throw new Error('profile home is not lazy');
  const ProfileHomePage = (await home.loadComponent()) as Type<unknown>;
  return { ProfileService, ProfileHomePage };
}

describe('واریز وجه به کارت بانکی', () => {
  const summary: CardRefundSummary = {
    balance: 700_000,
    refundable: 700_000,
    minimum: 10_000,
    refunds: [],
  };
  const preview: CardRefundPreview = {
    balance: 700_000,
    amount: 600_000,
    bankFee: 11000,
    netAmount: 589000,
    cards: [
      { maskedCard: '6037-99**-****-1111', amount: 400_000 },
      { maskedCard: '6219-86**-****-2222', amount: 189_000 },
    ],
  };

  async function render() {
    const { ProfileService, ProfileHomePage } = await loadProfile();
    const requestCardRefund = vi.fn(() =>
      of({ ...summary, balance: 100_000, refundable: 0 }),
    );
    TestBed.configureTestingModule({
      imports: [ProfileHomePage],
      providers: [
        provideRouter([]),
        {
          provide: ProfileService,
          useValue: {
            summary: () => throwError(() => new Error('offline')),
            cardRefunds: () => of(summary),
            cardRefundPreview: () => of(preview),
            requestCardRefund,
          },
        },
        {
          provide: AuthService,
          useValue: {
            profile: () => null,
            refreshProfile: () => Promise.reject(new Error('offline')),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(ProfileHomePage);
    await fixture.whenStable();
    fixture.detectChanges();
    return {
      fixture,
      root: fixture.nativeElement as HTMLElement,
      requestCardRefund,
    };
  }

  const byText = (root: ParentNode, text: string) =>
    Array.from(root.querySelectorAll('button')).find((button) =>
      button.textContent?.includes(text),
    );

  it('has no amount input: the sheet shows the full amount, each destination card, and the leftover', async () => {
    const { fixture, root, requestCardRefund } = await render();
    expect(root.textContent).toContain('واریز وجه به کارت بانکی');
    expect(root.textContent).toContain('تاریخچهٔ کیف پول شخصی');

    byText(root, 'واریز وجه به کارت بانکی')!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const sheet = document.body;
    expect(
      sheet.querySelector('[data-testid="payout-amount"]')?.textContent,
    ).toContain('۶۰۰٬۰۰۰');
    expect(sheet.textContent).toContain('کارمزد خدمات بانکی');
    expect(sheet.textContent).toContain('مبلغ خالص واریزی');
    expect(sheet.textContent).toContain('۵۸۹٬۰۰۰');
    const cards = Array.from(
      sheet.querySelectorAll('[data-testid="payout-card"]'),
    ).map((card) => card.textContent?.trim());
    expect(cards).toEqual(['6037-99**-****-1111', '6219-86**-****-2222']);
    expect(sheet.textContent).toContain('در کیف پول شخصی می‌ماند');
    expect(sheet.querySelector('hlm-sheet-content input')).toBeNull();

    const confirm = sheet.querySelector<HTMLButtonElement>(
      '[data-testid="payout-confirm"]',
    )!;
    expect(confirm.disabled).toBe(false);
    confirm.click();
    await fixture.whenStable();
    expect(requestCardRefund).toHaveBeenCalledWith(preview);
  });
});
