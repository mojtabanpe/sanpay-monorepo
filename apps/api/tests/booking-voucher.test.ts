import 'reflect-metadata';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  asciiDigits,
  glyphText,
  rtlRuns,
  runPieces,
} from '../src/app/tourism/voucher/rtl-runs';
import {
  BRAND,
  DEFAULT_SUPPORT_PHONE,
  renderVoucherPdf,
  stripSupplierNames,
  supportPhone,
  SUPPLIER_NAME_PATTERNS,
} from '../src/app/tourism/voucher/voucher-pdf';
import {
  flightTicketDocument,
  hotelVoucherDocument,
  VoucherService,
} from '../src/app/tourism/voucher/voucher.service';

const SUPPLIERS = [
  'هتل‌یار',
  'هتل یار',
  'اقامت۲۴',
  'اقامت 24',
  'Hotelyar',
  'eghamat24',
  'GRS',
];

const HOTEL = {
  referenceNo: '48213907',
  status: 'CONFIRMED',
  hotelName: 'هتل پارسیان آزادی (تهران) هتل‌یار',
  roomType: 'اتاق دو تخته — اقامت۲۴',
  checkin: '2026-12-20',
  nights: 3,
  guestName: 'علی رضایی',
  amount: 125_000_000,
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

const FLIGHT: any = {
  id: 'f1',
  status: 'CONFIRMED',
  confirmationCode: 'SP-88231',
  amount: 54_000_000,
  offer: {
    id: 'o',
    amount: 1,
    departure: LEG,
    returning: {
      ...LEG,
      origin: 'MHD',
      destination: 'THR',
      flightNumber: '453',
    },
  },
  tickets: [
    {
      id: 1,
      number: '0962145587412',
      pnr: 'XK7L2Q',
      passengerName: 'علی رضایی',
      direction: 'out',
    },
  ],
};

const airport = (iata: string) =>
  (({ THR: 'تهران مهرآباد', MHD: 'مشهد' }) as Record<string, string>)[iata] ??
  iata;

afterEach(() => {
  delete process.env.SUPPORT_PHONE;
});

function assertNoSupplier(texts: string[]) {
  const all = texts.join('\n');
  for (const pattern of SUPPLIER_NAME_PATTERNS) {
    assert.ok(
      !new RegExp(pattern.source, pattern.flags.replace('g', '')).test(all),
      `supplier name ${pattern} leaked: ${all}`,
    );
  }
  for (const name of SUPPLIERS)
    assert.ok(
      !all.toLowerCase().includes(name.toLowerCase()),
      `${name} leaked`,
    );
}

test('bidi: Persian and Latin runs are split, neutrals between Latin stay Latin', () => {
  const runs = rtlRuns('پرواز IR 452 به مشهد');
  assert.deepEqual(
    runs.map((r) => [r.rtl, r.text.trim()]),
    [
      [true, 'پرواز'],
      [false, 'IR 452'],
      [true, 'به مشهد'],
    ],
  );
  assert.deepEqual(
    runPieces({ rtl: true, text: 'به مشهد' }).filter((p) => p.trim()),
    ['به', 'مشهد'],
  );
});

test('glyphText mirrors brackets in RTL and converts Persian digits to ASCII for the FD font', () => {
  assert.equal(glyphText('(تهران)', true), ')تهران(');
  assert.equal(asciiDigits('۱۲۵٬۰۰۰'), '125٬000');
  assert.equal(glyphText(asciiDigits('۱۲۵'), false), '125');
  assert.equal(glyphText('XK7L2Q', false), 'XK7L2Q');
});

test('every supplier spelling is stripped', () => {
  for (const name of SUPPLIERS) {
    assert.ok(!stripSupplierNames(`هتل آزادی ${name}`).includes(name), name);
  }
  assert.equal(stripSupplierNames('هتل آزادی').trim(), 'هتل آزادی');
});

test('hotel voucher PDF: brand, tracking, hotel, dates, traveller and amount; no supplier name', async () => {
  const { pdf, text } = await renderVoucherPdf(hotelVoucherDocument(HOTEL));
  const all = text.join('\n');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  for (const expected of [
    BRAND,
    '48213907',
    'هتل پارسیان آزادی',
    'رسید رزرو هتل',
    'علی رضایی',
    'ریال',
    'تاریخ ورود',
    'تاریخ خروج',
    '۱۴۰۵',
  ])
    assert.ok(
      all.includes(expected) ||
        all.includes(
          expected.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))),
        ),
      `missing ${expected}`,
    );
  assertNoSupplier(text);
  assert.ok(!all.includes('واچر'), 'employee-facing PDF must say رسید, not واچر');
  const raw = pdf.toString('latin1');
  assert.match(raw, /\/BaseFont \/[A-Z]{6}\+Vazirmatn-FD/);
  assert.ok(!/hotelyar|eghamat|grs/i.test(raw), 'supplier name in raw PDF');
});

test('flight ticket PDF: route, passengers with ticket/PNR; no supplier name', async () => {
  const { text } = await renderVoucherPdf(
    flightTicketDocument(FLIGHT, airport),
  );
  const all = text.join('\n');
  for (const expected of [
    BRAND,
    'SP-88231',
    'تهران مهرآباد',
    'مشهد',
    'رفت و برگشت',
    'علی رضایی',
    'XK7L2Q',
    '0962145587412',
  ])
    assert.ok(all.includes(expected), `missing ${expected}`);
  assertNoSupplier(text);
});

test('support phone defaults to 09131786770 and SUPPORT_PHONE overrides it', async () => {
  assert.equal(DEFAULT_SUPPORT_PHONE, '09131786770');
  assert.equal(supportPhone(), '09131786770');
  process.env.SUPPORT_PHONE = '02112345678';
  assert.equal(supportPhone(), '02112345678');
  const { text } = await renderVoucherPdf(hotelVoucherDocument(HOTEL));
  assert.ok(text.join('\n').includes('02112345678'));
});

function service(booking: any, flight: any = FLIGHT) {
  const calls: any[] = [];
  const prisma: any = {
    hotelBooking: {
      findFirst: async (args: any) => {
        calls.push(args.where);
        return booking &&
          booking.employeeId === args.where.employeeId &&
          booking.id === args.where.id
          ? booking
          : null;
      },
    },
  };
  const flights: any = {
    receipt: async (employeeId: string) => {
      if (employeeId !== 'me') throw new NotFoundException();
      return flight;
    },
    airportLabel: async (iata: string) => airport(iata),
  };
  return { svc: new VoucherService(prisma, flights), calls };
}

test('hotel voucher: owner only (404 otherwise), confirmed only (409)', async () => {
  const booking = { ...HOTEL, id: 'b1', employeeId: 'me' };
  const { svc, calls } = service(booking);
  const ok = await svc.hotelVoucher('me', 'b1');
  assert.equal(ok.fileName, 'sanpay-receipt-48213907.pdf');
  assert.deepEqual(calls[0], { id: 'b1', employeeId: 'me' });
  await assert.rejects(
    svc.hotelVoucher('someone-else', 'b1'),
    NotFoundException,
  );
  for (const status of [
    'PENDING',
    'AWAITING_PAYMENT',
    'CANCELED',
    'REJECTED',
    'FAILED',
  ]) {
    const { svc: s } = service({ ...booking, status });
    await assert.rejects(s.hotelVoucher('me', 'b1'), ConflictException, status);
  }
});

test('flight ticket: owner only, confirmed with tickets only', async () => {
  const { svc } = service(null);
  const ok = await svc.flightTicket('me', 'f1');
  assert.equal(ok.fileName, 'sanpay-ticket-SP-88231.pdf');
  await assert.rejects(svc.flightTicket('other', 'f1'), NotFoundException);
  await assert.rejects(
    service(null, { ...FLIGHT, status: 'PENDING' }).svc.flightTicket(
      'me',
      'f1',
    ),
    ConflictException,
  );
  await assert.rejects(
    service(null, { ...FLIGHT, tickets: [] }).svc.flightTicket('me', 'f1'),
    ConflictException,
  );
});

test('hotel voucher shows both tracking codes and hides supplier text in the hotel code', async () => {
  const doc = hotelVoucherDocument({ ...HOTEL, providerReserveId: '1015577' });
  assert.equal(doc.trackingNo, HOTEL.referenceNo);
  assert.ok(doc.rows.some(row => row.label === 'کد پیگیری هتل' && row.value === '1015577'));
  for (const code of ['GRS-12', 'هتل‌یار', 'WorldGDS', 'تومن', 'اقامت۲۴']) {
    assert.ok(!hotelVoucherDocument({...HOTEL, providerReserveId: code}).rows.some(row => row.value === code));
  }
});
