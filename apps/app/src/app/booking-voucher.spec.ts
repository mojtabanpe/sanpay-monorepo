import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ActivatedRoute,
  Router,
  convertToParamMap,
  provideRouter,
} from '@angular/router';
import {
  BookingReceipt,
  FlightBookingReceipt,
  UpgIntentView,
} from '@sanpay/models';
import { of } from 'rxjs';

// اپلت‌ها lazy هستند و import ایستا ممنوع است؛ مثل production از مسیرها بارگذاری می‌شوند
async function tourismPage(path: string): Promise<Type<unknown>> {
  const { tourismRoutes } = await import('@sanpay/applets/tourism');
  const route = tourismRoutes.find((r) => r.path === path);
  return (await route!.loadComponent!()) as Type<unknown>;
}

const HOTEL: BookingReceipt = {
  id: 'b1',
  referenceNo: '48213907',
  status: 'CONFIRMED',
  providerName: 'هتل‌یار',
  hotelName: 'هتل آزادی',
  roomType: 'دو تخته',
  checkin: '2026-12-20',
  checkout: '2026-12-23',
  nights: 3,
  guestName: 'مسافر تست',
  amount: 125_000_000,
  walletName: 'گردشگری',
  remainingAfter: 0,
  createdAt: '2026-12-14T00:00:00Z',
};

const LEG = {
  key: 'k',
  origin: 'THR',
  destination: 'MHD',
  departureTime: '2026-12-21T08:30:00',
  arrivalTime: '',
  airline: 'IR',
  airlineName: 'ایران ایر',
  flightNumber: '452',
  flightClass: '',
  flightType: '',
  baggage: 20,
  stops: 0,
  capacity: 1,
  foreign: false,
  cancellationRules: [],
};

const FLIGHT = {
  id: 'f1',
  confirmationCode: 'SP-1',
  status: 'CONFIRMED',
  offer: { id: 'o', amount: 1, departure: LEG },
  amount: 54_000_000,
  refunded: false,
  walletName: 'گردشگری',
  createdAt: '2026-12-14T00:00:00Z',
  tickets: [
    { id: 1, number: '096', pnr: 'XK7', passengerName: 'P', direction: 'out' },
  ],
} as unknown as FlightBookingReceipt;

describe('booking cards: follow-up phone and PDF download', () => {
  const saved: string[] = [];

  beforeEach(() => {
    saved.length = 0;
    URL.createObjectURL = () => 'blob:test';
    URL.revokeObjectURL = () => undefined;
    // کلیک روی لینک دانلود در jsdom ناوبری نمی‌کند؛ فقط نام فایل ثبت می‌شود
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      saved.push(this.download);
    };
  });

  async function render(path: string, providers: unknown[] = []) {
    const Page = await tourismPage(path);
    TestBed.configureTestingModule({
      imports: [Page],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...(providers as never[]),
      ],
    });
    const fixture = TestBed.createComponent(Page);
    const http = TestBed.inject(HttpTestingController);
    return { fixture, http, el: fixture.nativeElement as HTMLElement };
  }

  it('carries occupancy into the quote and renders every companion without supplier labels', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    try {
      const queryParamMap = convertToParamMap({
        hotelId: 'eg:3',
        roomId: 'eg:3:4:5',
        adults: '2',
        ages: '7,0',
        checkin: '2030-01-01',
        nights: '1',
      });
      const { fixture, http, el } = await render('book', [
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap } } },
      ]);
      const req = http.expectOne((r) => r.url === '/api/tourism/quote');
      expect(req.request.params.get('capacity')).toBe('4');
      expect(req.request.params.get('childAges')).toBe('7,0');
      req.flush({
        room: { roomType: 'خانوادگی' },
        checkin: '2030-01-01',
        checkout: '2030-01-02',
        nights: 1,
        amount: 20000,
        wallets: [],
      });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelectorAll('input[maxlength="20"]').length).toBe(3);
      expect(el.textContent).toContain('نوزاد زیر یک سال');
      expect(el.textContent).toContain('کودک 7 ساله');
      expect(el.textContent).not.toMatch(/هتل‌یار|اقامت۲۴|تومن|WorldGDS|GRS/i);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('hotel card: amount, tracking no, then the follow-up phone (tel link); no supplier name', async () => {
    const { fixture, http, el } = await render('bookings');
    http
      .expectOne('/api/tourism/bookings')
      .flush([HOTEL, { ...HOTEL, id: 'b2', status: 'PENDING' }]);
    await fixture.whenStable();
    fixture.detectChanges();

    const summary = el.querySelector('[data-testid="booking-summary"]')!;
    const labels = [
      ...summary.querySelectorAll('span.text-muted-foreground'),
    ].map((s) => s.textContent?.trim());
    expect(labels).toEqual(['مبلغ', 'پیگیری صنعت‌پی', 'تلفن پیگیری']);
    const tel = summary.querySelector('a')!;
    expect(tel.getAttribute('href')).toBe('tel:+989131786770');
    expect(tel.textContent?.trim()).toBe('09131786770');
    expect(el.textContent).not.toContain('هتل‌یار');
    // فقط رزرو قطعی دکمهٔ رسید دارد
    expect(el.querySelectorAll('[data-testid="download-voucher"]').length).toBe(
      1,
    );
  });

  it('the follow-up phone is configurable', async () => {
    const { TOURISM_SUPPORT_PHONE } = await import('@sanpay/applets/tourism');
    const { fixture, http, el } = await render('bookings', [
      { provide: TOURISM_SUPPORT_PHONE, useValue: '09120000000' },
    ]);
    http.expectOne('/api/tourism/bookings').flush([HOTEL]);
    await fixture.whenStable();
    fixture.detectChanges();
    const tel = el.querySelector('[data-testid="booking-summary"] a')!;
    expect(tel.getAttribute('href')).toBe('tel:+989120000000');
  });

  it('«دانلود رسید» fetches the PDF as a blob and saves it', async () => {
    const { fixture, http, el } = await render('bookings');
    http.expectOne('/api/tourism/bookings').flush([HOTEL]);
    await fixture.whenStable();
    fixture.detectChanges();
    const button = el.querySelector(
      '[data-testid="download-voucher"]',
    ) as HTMLButtonElement;
    expect(button.textContent?.trim()).toBe('دانلود رسید');
    button.click();
    const req = http.expectOne('/api/tourism/bookings/b1/voucher');
    expect(req.request.responseType).toBe('blob');
    req.flush(new Blob(['%PDF-'], { type: 'application/pdf' }));
    await fixture.whenStable();
    expect(saved).toEqual(['sanpay-receipt-48213907.pdf']);
  });

  it('«دانلود بلیت» on a confirmed flight with tickets', async () => {
    const { fixture, http, el } = await render('flight-bookings');
    http
      .expectOne('/api/tourism/flights/bookings')
      .flush([
        FLIGHT,
        { ...FLIGHT, id: 'f2', status: 'PROCESSING', tickets: [] },
      ]);
    http.match('/api/tourism/flights/airports').forEach((r) => r.flush([]));
    await fixture.whenStable();
    fixture.detectChanges();
    const buttons = el.querySelectorAll('[data-testid="download-ticket"]');
    expect(buttons.length).toBe(1);
    expect(buttons[0].textContent?.trim()).toBe('دانلود بلیت');
    (buttons[0] as HTMLButtonElement).click();
    http
      .expectOne('/api/tourism/flights/bookings/f1/ticket')
      .flush(new Blob(['%PDF-']));
    await fixture.whenStable();
    expect(saved).toEqual(['sanpay-ticket-SP-1.pdf']);
  });
});

describe('UPG result: booking follow-up hint', () => {
  const HINT =
    'لطفاً برای پیگیری یا کنسل‌نمودن رزرو خود به قسمت رزروها در منوی پروفایل مراجعه فرمایید.';

  async function render(
    path: string,
    gateway: UpgIntentView['gateway'] = null,
  ) {
    const { UpgService, upgRoutes } = await import('@sanpay/applets/upg');
    const route = upgRoutes.find((r) => r.path === ':intentId/result');
    const Page = (await route!.loadComponent!()) as Type<unknown>;
    const intent = {
      id: 'i1',
      purpose: 'HOTEL',
      status: 'COMPLETED',
      title: 'رزرو هتل',
      subtitle: null,
      amount: 1,
      gatewayAmount: 0,
      failureReason: null,
      expiresAt: '2099-01-01T00:00:00Z',
      sources: [],
      suggested: [],
      cardAvailable: true,
      gateway,
      result: { kind: 'link', path, label: 'مشاهدهٔ رزروها' },
      backPath: '/tourism',
    } as unknown as UpgIntentView;
    TestBed.configureTestingModule({
      imports: [Page],
      providers: [
        { provide: UpgService, useValue: { view: () => of(intent) } },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { paramMap: convertToParamMap({ intentId: 'i1' }) },
          },
        },
        {
          provide: Router,
          useValue: { navigate: vi.fn(), navigateByUrl: vi.fn() },
        },
      ],
    });
    const fixture = TestBed.createComponent(Page);
    await fixture.whenStable();
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="booking-follow-up-hint"]',
    );
  }

  it('shows the hint for hotel and flight (wallet or card payment)', async () => {
    const hotel = await render('/tourism/bookings');
    expect(hotel?.textContent?.replace(/\s+/g, ' ').trim()).toBe(HINT);
    TestBed.resetTestingModule();
    const flight = await render('/tourism/flight-bookings', {
      status: 'VERIFIED',
    } as UpgIntentView['gateway']);
    expect(flight).not.toBeNull();
  });

  it('no hint for non-booking results', async () => {
    expect(await render('/profile')).toBeNull();
  });
});
