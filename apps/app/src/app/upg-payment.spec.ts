import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { UpgIntentView } from '@sanpay/models';
import { of } from 'rxjs';

// `@sanpay/applets/upg` is lazy-loaded in app.routes, so static imports of
// it are forbidden by @nx/enforce-module-boundaries. Load the pay page the
// same way production does: dynamically, through the applet's routes.
async function loadUpgPay() {
  const { UpgService, upgRoutes } = await import('@sanpay/applets/upg');
  const payRoute = upgRoutes.find((route) => route.path === ':intentId');
  if (!payRoute?.loadComponent) {
    throw new Error('upg pay route is not a lazy component route');
  }
  const UpgPayPage = (await payRoute.loadComponent()) as Type<unknown>;
  return { UpgService, UpgPayPage };
}

describe('flight payment from credit', () => {
  const source = {
    allocationId: 'tourism-wallet',
    name: 'گردشگری',
    icon: 'travel',
    max: 10_000_000,
    kind: 'WELFARE' as const,
  };
  const intent: UpgIntentView = {
    id: 'flight-payment',
    purpose: 'FLIGHT',
    status: 'PENDING',
    title: 'بلیت پرواز',
    subtitle: null,
    amount: 2_000_000,
    gatewayAmount: 0,
    failureReason: null,
    expiresAt: '2099-01-01T00:00:00Z',
    sources: [source],
    suggested: [{ allocationId: source.allocationId, amount: 2_000_000 }],
    cardAvailable: false,
    gateway: null,
    result: null,
    backPath: '/tourism/flights',
  };

  async function render(payment: UpgIntentView = intent) {
    const { UpgService, UpgPayPage } = await loadUpgPay();
    TestBed.configureTestingModule({
      imports: [UpgPayPage],
      providers: [
        { provide: UpgService, useValue: { view: () => of(payment) } },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { paramMap: convertToParamMap({ intentId: payment.id }) },
          },
        },
        { provide: Router, useValue: { navigate: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(UpgPayPage);
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const payButton = () =>
      Array.from(root.querySelectorAll('button')).find((button) =>
        button.textContent?.trim().startsWith('پرداخت'),
      )!;
    return { fixture, root, payButton };
  }

  it('keeps both wallet amounts LTR with the unit outside the editable value', async () => {
    const { root, fixture } = await render({
      ...intent,
      amount: 300_000_000,
      suggested: [],
      sources: ['گردشگری', 'بن‌ها'].map((name, i) => ({
        ...source,
        name,
        allocationId: 'wallet-' + i,
        max: 150_000_000,
      })),
    });
    const inputs = root.querySelectorAll('input');
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect(input.dir).toBe('ltr');
      expect(input.nextElementSibling?.textContent?.trim()).toBe('ریال');
      input.value = '۱۲۲,۰۰۰,۰۰۰';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      expect(input.value).toBe('122٬000٬000');
      expect(input.selectionStart).toBe(input.value.length);
      input.value = input.value.slice(0, -1);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      expect(input.value).toBe('12٬200٬000');
      expect(input.selectionStart).toBe(input.value.length);
    }
  });

  for (const amount of [0, 1000000, 2000000]) {
    it(
      'shows bank fee only for card remainder with credit ' + amount,
      async () => {
        const { root } = await render({
          ...intent,
          bankFee: 11000,
          cardAvailable: true,
          suggested: amount
            ? [{ allocationId: source.allocationId, amount }]
            : [],
        });
        expect(root.textContent?.includes('کارمزد خدمات بانکی')).toBe(
          amount < 2000000,
        );
        expect(root.textContent).not.toContain('در صورت لغو بازگردانده');
        if (amount < 2000000) {
          expect(root.textContent).toContain('۱۱٬۰۰۰ ریال');
          expect(root.textContent).toContain('۲٬۰۱۱٬۰۰۰ ریال');
        }
      },
    );
  }

  it('enables full credit payment when the wallet exceeds the fare and cards are unavailable', async () => {
    const { payButton } = await render();
    expect(payButton().textContent).toContain('پرداخت از اعتبار');
    expect(payButton().disabled).toBe(false);
  });

  it('caps entered credit at the fare instead of disabling payment', async () => {
    const { fixture, root, payButton } = await render();
    const input = root.querySelector('input')!;
    input.value = String(source.max);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    expect(input.value.replace(/\D/g, '')).toBe(String(intent.amount));
    expect(payButton().disabled).toBe(false);
  });

  it('keeps payment blocked when credit is insufficient and cards are unavailable', async () => {
    const { payButton } = await render({
      ...intent,
      sources: [{ ...source, max: 1_000_000 }],
      suggested: [{ allocationId: source.allocationId, amount: 1_000_000 }],
    });
    expect(payButton().disabled).toBe(true);
  });

  it('reserves the amounts already selected from other credit sources', async () => {
    const { fixture, root, payButton } = await render({
      ...intent,
      sources: [
        source,
        {
          ...source,
          allocationId: 'personal',
          name: 'ماندهٔ برگشتی',
          kind: 'PERSONAL',
        },
      ],
      suggested: [
        { allocationId: source.allocationId, amount: 1_000_000 },
        { allocationId: 'personal', amount: 1_000_000 },
      ],
    });
    const input = root.querySelector('input')!;
    input.value = String(source.max);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    expect(input.value.replace(/\D/g, '')).toBe('1000000');
    expect(payButton().disabled).toBe(false);
  });
});
