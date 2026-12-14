import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { UpgIntentView } from '@sanpay/models';
import { of } from 'rxjs';

// Same lazy load as upg-payment.spec: the applet may not be imported statically.
async function loadUpgPay() {
  const { UpgService, upgRoutes } = await import('@sanpay/applets/upg');
  const payRoute = upgRoutes.find((route) => route.path === ':intentId');
  if (!payRoute?.loadComponent) {
    throw new Error('upg pay route is not a lazy component route');
  }
  const UpgPayPage = (await payRoute.loadComponent()) as Type<unknown>;
  return { UpgService, UpgPayPage };
}

describe('tourism payment order: personal cash → tourism wallet → card', () => {
  const personal = {
    allocationId: 'personal',
    name: 'مانده از پرداخت‌های کارتی قبلی',
    icon: 'card',
    max: 300_000,
    kind: 'PERSONAL' as const,
    locked: true,
  };
  const tourism = {
    allocationId: 'tourism-wallet',
    name: 'گردشگری',
    icon: 'travel',
    max: 600_000,
    kind: 'WELFARE' as const,
  };
  const intent: UpgIntentView = {
    id: 'hotel-payment',
    purpose: 'HOTEL',
    status: 'PENDING',
    title: 'رزرو هتل',
    subtitle: null,
    amount: 1_000_000,
    gatewayAmount: 0,
    failureReason: null,
    expiresAt: '2099-01-01T00:00:00Z',
    sources: [personal, tourism],
    suggested: [
      { allocationId: 'personal', amount: 300_000 },
      { allocationId: 'tourism-wallet', amount: 600_000 },
    ],
    cardAvailable: true,
    gateway: null,
    result: null,
    backPath: '/tourism',
  };

  async function render() {
    const { UpgService, UpgPayPage } = await loadUpgPay();
    TestBed.configureTestingModule({
      imports: [UpgPayPage],
      providers: [
        { provide: UpgService, useValue: { view: () => of(intent) } },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { paramMap: convertToParamMap({ intentId: intent.id }) },
          },
        },
        { provide: Router, useValue: { navigate: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(UpgPayPage);
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const inputs = () => Array.from(root.querySelectorAll('input'));
    const button = (label: string) =>
      Array.from(root.querySelectorAll('button')).filter(
        (b) => b.textContent?.trim() === label,
      );
    return { fixture, root, inputs, button };
  }

  it('shows personal cash first, read-only, without a «حداکثر» button', async () => {
    const { root, inputs, button } = await render();
    const [cash, wallet] = inputs();
    expect(cash.readOnly).toBe(true);
    expect(cash.getAttribute('aria-readonly')).toBe('true');
    expect(wallet.readOnly).toBe(false);
    expect(cash.value.replace(/\D/g, '')).toBe('300000');
    expect(button('حداکثر')).toHaveLength(1);
    expect(root.textContent).toContain('پیش از اعتبار گردشگری');
  });

  it('«همه با کارت» clears only the tourism wallet and keeps the personal cash', async () => {
    const { fixture, inputs, button } = await render();
    button('همه با کارت')[0].click();
    await fixture.whenStable();
    const [cash, wallet] = inputs();
    expect(cash.value.replace(/\D/g, '')).toBe('300000');
    expect(wallet.value.replace(/\D/g, '') || '0').toBe('0');
    expect(button('همه با کارت')).toHaveLength(0);
    expect(button('استفاده از اعتبار')).toHaveLength(1);
  });
});
