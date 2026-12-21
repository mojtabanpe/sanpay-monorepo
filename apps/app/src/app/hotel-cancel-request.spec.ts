import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BookingReceipt } from '@sanpay/models';
import { of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';

// The tourism applet is lazy-loaded; load the page through its routes.
async function loadMyBookings() {
  const { TourismService, tourismRoutes } =
    await import('@sanpay/applets/tourism');
  const route = tourismRoutes.find((r) => r.path === 'bookings');
  if (!route?.loadComponent) throw new Error('bookings route is not lazy');
  const Page = (await route.loadComponent()) as Type<unknown>;
  return { TourismService, Page };
}

const base: BookingReceipt = {
  id: 'b1',
  referenceNo: '48213907',
  status: 'CONFIRMED',
  providerName: 'هتل‌یار',
  hotelName: 'هتل نمونه',
  roomType: 'دو تخته',
  checkin: '2099-01-10',
  checkout: '2099-01-12',
  nights: 2,
  guestName: 'مسافر آزمایشی',
  amount: 10_000_000,
  walletName: 'گردشگری',
  remainingAfter: 0,
  createdAt: '2026-12-01T10:00:00Z',
};

describe('hotel cancel request', () => {
  async function render(
    bookings: BookingReceipt[],
    requestCancel = vi.fn(),
    refreshBooking = vi.fn(),
    decideCancel = vi.fn(),
    myBookings = () => of(bookings),
  ) {
    const { TourismService, Page } = await loadMyBookings();
    TestBed.configureTestingModule({
      imports: [Page],
      providers: [
        provideRouter([]),
        {
          provide: TourismService,
          useValue: {
            myBookings,
            refreshBooking,
            decideCancel,
            requestCancel,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(Page);
    await fixture.whenStable();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const button = (text: string, scope: ParentNode = document) =>
      Array.from(scope.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(text),
      );
    return { fixture, root, button, requestCancel };
  }

  afterEach(() => document.body.replaceChildren());

  it('enables a recent booking at 15 minutes without reloading', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const { root, button, fixture, requestCancel } = await render([
        { ...base, createdAt: new Date(Date.now() - 899_000).toISOString() },
      ]);
      const cancel = button('کنسل کردن رزرو', root)!;
      expect(cancel.disabled).toBe(true);
      expect(root.textContent).toContain('۱۵ دقیقه');
      cancel.click();
      expect(requestCancel).not.toHaveBeenCalled();
      vi.advanceTimersByTime(999);
      fixture.detectChanges();
      expect(cancel.disabled).toBe(true);
      vi.advanceTimersByTime(1);
      fixture.detectChanges();
      expect(cancel.disabled).toBe(false);
      expect(root.textContent).not.toContain('۱۵ دقیقه');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a delayed fee, retries failed reads and never decides automatically', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const request = {
        status: 'PENDING' as const,
        autoUpdate: true,
        createdAt: base.createdAt,
        decidedAt: null,
        note: null,
        refundAmount: null,
      };
      const pending = {
        ...base,
        status: 'CANCEL_REQUESTED' as const,
        cancelRequest: request,
      };
      const decide = vi.fn(() => of({ submitted: true }));
      const read = vi
        .fn()
        .mockReturnValueOnce(of([pending]))
        .mockReturnValueOnce(throwError(() => new Error('offline')))
        .mockReturnValue(
          of([{ ...pending, cancelRequest: { ...request, penalty: 25000 } }]),
        );
      const { fixture, root, button, requestCancel } = await render(
        [pending],
        vi.fn(),
        vi.fn(),
        decide,
        read,
      );
      expect(button('تأیید جریمه', root)).toBeUndefined();
      vi.advanceTimersByTime(30_000);
      fixture.detectChanges();
      expect(root.textContent).toContain('۱۵ دقیقه');
      expect(root.textContent).toContain('۲۵٬۰۰۰ ریال');
      expect(button('تأیید جریمه', root)).toBeTruthy();
      expect(requestCancel).not.toHaveBeenCalled();
      expect(decide).not.toHaveBeenCalled();
      button('انصراف از کنسلی', root)!.click();
      expect(decide).toHaveBeenCalledWith(
        'b1',
        false,
        25000,
        request.createdAt,
      );
      await fixture.whenStable();
      fixture.destroy();
      const calls = read.mock.calls.length;
      vi.advanceTimersByTime(60_000);
      expect(read).toHaveBeenCalledTimes(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires explicit consent even for a zero fee and sends the quote identifier', async () => {
    const decide = vi.fn(() => of({ submitted: true }));
    const createdAt = '2026-12-20T10:00:00Z';
    const { root, button } = await render(
      [
        {
          ...base,
          status: 'CANCEL_REQUESTED',
          cancelRequest: {
            status: 'PENDING',
            createdAt,
            penalty: 0,
            decidedAt: null,
            refundAmount: null,
            note: null,
          },
        },
      ],
      vi.fn(),
      vi.fn(),
      decide,
    );
    expect(decide).not.toHaveBeenCalled();
    expect(button('انصراف از کنسلی', root)).toBeTruthy();
    button('تأیید جریمه و کنسلی', root)!.click();
    expect(decide).toHaveBeenCalledWith('b1', true, 0, createdAt);
  });

  it('shows both tracking codes, checks pending on entry and blocks repeated clicks', async () => {
    const refresh = vi.fn(() => of({ changed: false, retryAfter: 60 }));
    const { fixture, root, button } = await render(
      [{ ...base, status: 'PENDING', providerReserveId: '1015577' }],
      vi.fn(),
      refresh,
    );
    await fixture.whenStable();
    fixture.detectChanges();
    for (const value of [
      'پیگیری صنعت‌پی',
      'کد پیگیری هتل',
      '48213907',
      '1015577',
    ])
      expect(root.textContent).toContain(value);
    expect(root.textContent).not.toContain('هتل‌یار');
    expect(refresh).toHaveBeenCalledWith('b1');
    const retry = button('بروزرسانی وضعیت', root);
    if (!retry) throw new Error('Missing refresh button');
    expect(retry.disabled).toBe(true);
    retry.click();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('shows the cancel button only for a future CONFIRMED booking', async () => {
    const { root, button } = await render([
      base,
      { ...base, id: 'b2', status: 'PENDING' },
      { ...base, id: 'b3', checkin: '2020-01-01', checkout: '2020-01-03' },
    ]);
    const buttons = Array.from(root.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('کنسل کردن رزرو'),
    );
    expect(buttons.length).toBe(1);
    expect(button('کنسل کردن رزرو', root)).toBeTruthy();
  });

  it('asks «مطمئنید؟» first and only then sends the request', async () => {
    const requestCancel = vi.fn(() =>
      of({
        status: 'PENDING' as const,
        createdAt: '2026-12-14T10:00:00Z',
        decidedAt: null,
        note: null,
        refundAmount: null,
      }),
    );
    const { fixture, root, button } = await render([base], requestCancel);
    button('کنسل کردن رزرو', root)!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.body.textContent).toContain('مطمئنید؟');
    expect(requestCancel).not.toHaveBeenCalled();

    button('بله، کنسل شود')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(requestCancel).toHaveBeenCalledWith('b1');
    expect(root.textContent).toContain('در حال کنسل شدن');
    expect(button('کنسل کردن رزرو', root)).toBeUndefined();
  });

  it('keeps the sheet open with the server message on failure', async () => {
    const requestCancel = vi.fn(() =>
      throwError(
        () =>
          new HttpErrorResponse({
            status: 409,
            error: { message: 'تاریخ ورود گذشته و رزرو قابل کنسلی نیست' },
          }),
      ),
    );
    const { fixture, root, button } = await render([base], requestCancel);
    button('کنسل کردن رزرو', root)!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    button('بله، کنسل شود')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.body.textContent).toContain(
      'تاریخ ورود گذشته و رزرو قابل کنسلی نیست',
    );
    expect(root.textContent).not.toContain('در حال کنسل شدن');
  });

  it('labels canceled bookings «کنسل شد» and voided requests «باطل شد»', async () => {
    const { root } = await render([
      { ...base, status: 'CANCELED', refundedAmount: 7_000_000 },
      {
        ...base,
        id: 'b2',
        cancelRequest: {
          status: 'REJECTED',
          createdAt: '2026-12-10T10:00:00Z',
          decidedAt: '2026-12-11T10:00:00Z',
          note: 'هتل نپذیرفت',
          refundAmount: null,
        },
      },
    ]);
    expect(root.textContent).toContain('کنسل شد');
    expect(root.textContent).toContain('درخواست کنسلی باطل شد');
    expect(root.textContent).toContain('هتل نپذیرفت');
  });
});
