import { TravelersService } from '../src/app/tourism/travelers.service';
import {
  BadGatewayException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  FlightBookingInput,
  FlightOffer,
  FlightSearchInput,
} from '@sanpay/models';
import {
  flightAmount,
  formatCancellationRules,
  FlightProvider,
  FlightProviderRejectedException,
  mapFlightOffers,
} from '../src/app/tourism/flights/flight-provider';
import {
  FlightsService,
  isValidIranianNationalCode,
  validateFlightPassengers,
  validateFlightSearch,
} from '../src/app/tourism/flights/flights.service';
import {
  BookFlightDto,
  SearchFlightsDto,
} from '../src/app/tourism/flights/flights.dto';
import { PrismaService } from '../src/app/prisma/prisma.service';
import { UpgService } from '../src/app/upg/upg.service';
import { PaymentIntent } from '../src/generated/prisma/client';

const search: FlightSearchInput = {
  origin: 'THR',
  destination: 'MHD',
  departureDate: '2090-01-01',
  adults: 1,
  children: 0,
  infants: 0,
};
const leg = {
  flight_key: 'flight-key',
  origin: 'THR',
  destination: 'MHD',
  departure_time: '2090-01-01 20:00:00',
  arrival_time: '2090-01-01 22:00:00',
  is_foreign: false,
  baggage: 20,
  stops: 0,
  capacity: 3,
  routes: [
    {
      airline: 'IR',
      flight_number: '123',
      flight_class: 'economy',
      flight_type: 'charter',
      cancellation_rules: [],
    },
  ],
};
const raw = [
  {
    departure_flight: leg,
    return_flight: null,
    total_price: {
      adult_guest_price: 1000,
      child_guest_price: 500,
      infant_guest_price: 200,
    },
  },
];
const offer = mapFlightOffers(raw, search, 'IRR')[0];
const input: FlightBookingInput = {
  quoteId: 'c177b991-0735-421b-a4e8-edff6e5d9a71',
  bookerFirstName: 'علی',
  bookerLastName: 'احمدی',
  mobile: '09121234567',
  passengers: [
    {
      firstName: 'Ali',
      lastName: 'Ahmadi',
      birthdate: '2070-01-01',
      nationality: 'IR',
      nationalCode: '0492578631',
      type: 'adult',
      gender: 'male',
    },
  ],
};

test('keeps IRR prices as rial, converts IRT, and totals each passenger category', () => {
  assert.equal(offer.amount, 1000);
  assert.equal(
    flightAmount(
      raw[0].total_price,
      { ...search, adults: 2, children: 1, infants: 1 },
      'IRR',
    ),
    2700,
  );
  assert.equal(flightAmount(raw[0].total_price, search, 'IRT'), 10000);
  assert.throws(() => flightAmount(raw[0].total_price, search, ''));
  // ریال اعشار ندارد، ولی مضرب ۱۰ بودن دیگر شرط نیست
  assert.equal(
    flightAmount({ adult_guest_price: 10001 }, search, 'IRR'),
    10001,
  );
  assert.throws(() => flightAmount({ adult_guest_price: -10 }, search, 'IRR'));
});
test('reads cancellation rules in every spelling seen, on route or flight', () => {
  const withRules = (route: unknown[], flight?: unknown[]) => [
    {
      ...raw[0],
      departure_flight: {
        ...leg,
        ...(flight ? { cancellation_rules: flight } : {}),
        routes: [{ ...leg.routes[0], cancellation_rules: route }],
      },
    },
  ];
  const rules = (route: unknown[], flight?: unknown[]) =>
    mapFlightOffers(withRules(route, flight), search, 'IRR')[0].departure
      .cancellationRules;
  assert.deepEqual(
    rules([{ timeframe_description: 'تا ۲۴ ساعت قبل', penalty_percent: 30 }]),
    ['تا ۲۴ ساعت قبل — ۳۰٪ جریمه'],
  );
  assert.deepEqual(rules([{ description: 'از ۳ ساعت قبل', percent: '80' }]), [
    'از ۳ ساعت قبل — ۸۰٪ جریمه',
  ]);
  assert.deepEqual(rules([], ['غیرقابل استرداد']), ['غیرقابل استرداد']);
  // an unreadable rule is dropped (and logged) instead of failing the search
  assert.deepEqual(rules([{ from: 3, to: 24 }]), []);
});
test('cancellation rules: earliest window first, exact duplicates dropped, malformed rows skipped', () => {
  const row = (
    description: string,
    percent: number,
    from: { day?: number; hour?: number } = {},
  ) => ({
    rate_class: 'S',
    penalty_percent: percent,
    from_day_count: from.day ?? null,
    from_hour_count: from.hour ?? null,
    timeframe_description: description,
  });
  assert.deepEqual(
    formatCancellationRules([
      row('از 3 ساعت قبل از پرواز به بعد', 60, { hour: 3 }),
      row('از زمان صدور بلیط تا 24 ساعت قبل از پرواز', 30),
      row('از 12:00 ظهر 1 روز قبل از پرواز تا 3 ساعت قبل از پرواز', 40, {
        day: 1,
      }),
      row('از زمان صدور بلیط تا 24 ساعت قبل از پرواز', 30),
      { penalty_percent: 10 },
    ]),
    [
      'از زمان صدور بلیط تا 24 ساعت قبل از پرواز — ۳۰٪ جریمه',
      'از 12:00 ظهر 1 روز قبل از پرواز تا 3 ساعت قبل از پرواز — ۴۰٪ جریمه',
      'از 3 ساعت قبل از پرواز به بعد — ۶۰٪ جریمه',
    ],
  );
  assert.deepEqual(formatCancellationRules(null), []);
});

test('keeps paired return flights and rejects mismatched dates/routes or capacity', () => {
  assert.equal(mapFlightOffers(raw, { ...search, adults: 4 }, 'IRR').length, 0);
  assert.equal(
    mapFlightOffers(raw, { ...search, departureDate: '2090-01-02' }, 'IRR')
      .length,
    0,
  );
  const round = [
    {
      ...raw[0],
      return_flight: {
        ...leg,
        flight_key: 'return-key',
        origin: 'MHD',
        destination: 'THR',
        departure_time: '2090-01-03 20:00:00',
      },
    },
  ];
  assert.equal(
    mapFlightOffers(round, { ...search, returnDate: '2090-01-03' }, 'IRR')[0]
      .returning?.key,
    'return-key',
  );
  assert.equal(mapFlightOffers(round, search, 'IRR').length, 0);
});
test('validates dates, counts, passenger identities and passports', () => {
  assert.equal(isValidIranianNationalCode('0492578631'), true);
  assert.equal(isValidIranianNationalCode('3060123456'), false);
  assert.equal(isValidIranianNationalCode('1111111111'), false);
  assert.throws(() => validateFlightSearch({ ...search, origin: 'MHD' }));
  assert.throws(() =>
    validateFlightSearch({ ...search, departureDate: '2000-01-01' }),
  );
  assert.throws(() => validateFlightSearch({ ...search, infants: 2 }));
  assert.ok(
    validateSync(plainToInstance(SearchFlightsDto, { ...search, adults: 1.5 }))
      .length,
  );
  assert.ok(
    validateSync(
      plainToInstance(SearchFlightsDto, {
        ...search,
        departureDate: '2090-02-31',
      }),
    ).length,
  );
  assert.equal(validateSync(plainToInstance(BookFlightDto, input)).length, 0);
  validateFlightPassengers(input, search, offer);
  assert.throws(() =>
    validateFlightPassengers(
      { ...input, passengers: [input.passengers[0], input.passengers[0]] },
      { ...search, adults: 2 },
      offer,
    ),
  );
  assert.throws(() =>
    validateFlightPassengers(input, search, {
      ...offer,
      departure: { ...offer.departure, foreign: true },
    }),
  );
  assert.throws(() =>
    validateFlightPassengers(
      {
        ...input,
        passengers: [{ ...input.passengers[0], birthdate: '2089-01-01' }],
      },
      search,
      offer,
    ),
  );
  assert.throws(() =>
    validateFlightPassengers(
      {
        ...input,
        passengers: [{ ...input.passengers[0], nationalCode: '3060123456' }],
      },
      search,
      offer,
    ),
  );
});

function harness(
  options: {
    existing?: boolean;
    foreignOwner?: boolean;
    timeoutAt?: 'create' | 'book';
    rejectCreate?: boolean;
    status?: string;
    lockedAmount?: number;
    /** backdate createdAt (cancel delay tests) */
    createdAtAgoMs?: number;
    inquiryStatus?: string;
    inquiryFee?: number;
    cancelStatus?: string;
    cancelFee?: number;
    cancelError?: boolean;
    decideStatus?: string;
  } = {},
) {
  let row: Record<string, unknown> | null = options.existing
    ? {
        id: 'booking',
        employeeId: options.foreignOwner ? 'other' : 'employee',
        intentId: 'intent',
        status: 'CONFIRMED',
        amount: 1000n,
        refunded: false,
        confirmationCode: 'ABC',
        cancelRequestedAt: null,
        cancelNote: null,
        cancelPhase: null,
        cancelFee: null,
        cancelDecidedAt: null,
        tickets: [],
        createdAt: new Date(Date.now() - (options.createdAtAgoMs ?? 0)),
      }
    : null;
  const counts = {
    intent: 0,
    create: 0,
    book: 0,
    refunds: 0,
    cancel: 0,
    acceptCancel: 0,
    rejectCancel: 0,
  };
  let refunded = 0n;
  const quote = {
    id: input.quoteId,
    employeeId: 'employee',
    expiresAt: new Date(Date.now() + 60000),
    search,
    offer,
    amount: 1000n,
  };
  /** شرط‌های where که سرویس برای ادعای یک‌باره روی آن‌ها حساب می‌کند */
  const matches = (where: Record<string, unknown>) => {
    if (!row) return false;
    if (where['id'] !== undefined && row['id'] !== where['id']) return false;
    if (
      where['employeeId'] !== undefined &&
      row['employeeId'] !== where['employeeId']
    )
      return false;
    const status = where['status'] as string | { in?: string[] } | undefined;
    if (typeof status === 'string' && row['status'] !== status) return false;
    if (
      status &&
      typeof status === 'object' &&
      status.in &&
      !status.in.includes(row['status'] as string)
    )
      return false;
    if (where['refunded'] === false && row['refunded']) return false;
    if (where['amount'] !== undefined && row['amount'] !== where['amount'])
      return false;
    if ('cancelRequestedAt' in where && row['cancelRequestedAt'] != null)
      return false;
    const phase = where['cancelPhase'] as
      string | { in?: string[] } | undefined;
    if (typeof phase === 'string' && row['cancelPhase'] !== phase) return false;
    if (
      phase &&
      typeof phase === 'object' &&
      phase.in &&
      !phase.in.includes(row['cancelPhase'] as string)
    )
      return false;
    if (
      where['cancelFee'] !== undefined &&
      row['cancelFee'] !== where['cancelFee']
    )
      return false;
    return true;
  };
  const db = {
    flightQuote: { findFirst: async () => quote },
    flightBooking: {
      findUnique: async () => row,
      findUniqueOrThrow: async () => ({ ...row, quote }),
      findMany: async () =>
        row &&
        ['PROCESSING', 'REVIEW', 'CANCEL_REQUESTED'].includes(
          row['status'] as string,
        )
          ? [row]
          : [],
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        matches(where) ? { ...row, quote, allocation: null } : null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        row = {
          id: 'booking',
          refunded: false,
          tickets: [],
          confirmationCode: null,
          createdAt: new Date(),
          ...data,
        };
        return row;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(row ?? {}, data);
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        if (!matches(where)) return { count: 0 };
        Object.assign(row ?? {}, data);
        return { count: 1 };
      },
    },
    walletAllocation: { findMany: async () => [{ id: 'tourism-wallet' }] },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  /** UPG: کسر و برگشت پول فقط از اینجا — اینجا فقط شمرده می‌شود */
  const upg = {
    createIntent: async () => {
      counts.intent++;
      return { id: 'intent' };
    },
    refund: async (_intentId: string, amount: bigint) => {
      counts.refunds++;
      refunded += BigInt(amount);
      return BigInt(amount);
    },
    paidSources: async () => [
      { name: 'گردشگری', icon: null, amount: 1000, personal: false },
    ],
  };
  const provider = {
    assertConfigured: () => undefined,
    search: async (): Promise<FlightOffer[]> => [offer],
    create: async () => {
      counts.create++;
      if (options.rejectCreate) throw new FlightProviderRejectedException();
      if (options.timeoutAt === 'create') throw new Error('timeout');
      return {
        confirmationCode: 'ABC',
        status: 'approved',
        totalAmount: options.lockedAmount ?? 1000,
        tickets: [],
      };
    },
    book: async () => {
      counts.book++;
      if (options.timeoutAt === 'book' && counts.book === 1)
        throw new Error('timeout');
      return {
        confirmationCode: 'ABC',
        status: options.status ?? 'booked',
        tickets: [],
      };
    },
    inquiry: async () => ({
      confirmationCode: 'ABC',
      status: options.inquiryStatus ?? 'approved',
      totalAmount: options.lockedAmount ?? 1000,
      ...(options.inquiryFee !== undefined
        ? { cancelFee: options.inquiryFee }
        : {}),
      tickets: [],
    }),
    cancel: async () => {
      counts.cancel++;
      if (options.cancelError) throw new Error('timeout');
      return {
        confirmationCode: 'ABC',
        status: options.cancelStatus ?? 'canceling',
        ...(options.cancelFee !== undefined
          ? { cancelFee: options.cancelFee }
          : {}),
        tickets: [],
      };
    },
    acceptCancel: async () => {
      counts.acceptCancel++;
      return {
        confirmationCode: 'ABC',
        status: options.decideStatus ?? 'canceled',
        ...(options.cancelFee !== undefined
          ? { cancelFee: options.cancelFee }
          : {}),
        tickets: [],
      };
    },
    rejectCancel: async () => {
      counts.rejectCancel++;
      return {
        confirmationCode: 'ABC',
        status: options.decideStatus ?? 'booked',
        tickets: [],
      };
    },
  };
  const service = new FlightsService(
    db as unknown as PrismaService,
    provider as unknown as FlightProvider,
    upg as unknown as UpgService,
    { remember: async () => undefined } as unknown as TravelersService,
  );
  const intent = { id: 'intent' } as unknown as PaymentIntent;
  return {
    service,
    counts,
    refunded: () => refunded,
    /** آنچه UPG بعد از کسر کامل پول صدا می‌زند */
    fulfill: () => service.fulfillBooking(intent),
    receipt: () => service.receipt('employee', 'booking'),
  };
}
test('duplicate quote returns the existing payment intent without charging or calling provider', async () => {
  const h = harness({ existing: true });
  assert.deepEqual(await h.service.book('employee', input), {
    intentId: 'intent',
  });
  assert.deepEqual(h.counts, {
    intent: 0,
    create: 0,
    book: 0,
    refunds: 0,
    cancel: 0,
    acceptCancel: 0,
    rejectCancel: 0,
  });
});
test('cannot access another employee reservation by guessing a quote', async () => {
  const h = harness({ existing: true, foreignOwner: true });
  await assert.rejects(h.service.book('employee', input));
  assert.equal(h.counts.create, 0);
});
test('booking only opens a UPG intent; nothing reaches the provider before payment', async () => {
  const h = harness();
  assert.deepEqual(await h.service.book('employee', input), {
    intentId: 'intent',
  });
  assert.equal((await h.receipt()).status, 'AWAITING_PAYMENT');
  assert.deepEqual(h.counts, {
    intent: 1,
    create: 0,
    book: 0,
    refunds: 0,
    cancel: 0,
    acceptCancel: 0,
    rejectCancel: 0,
  });
});
test('successful fulfillment runs create then book once', async () => {
  const h = harness();
  await h.service.book('employee', input);
  await h.fulfill();
  assert.equal((await h.receipt()).status, 'CONFIRMED');
  // UPG ممکن است دوباره صدا بزند (مثلاً callback تکراری) — نباید دوباره صادر شود
  await h.fulfill();
  assert.deepEqual(h.counts, {
    intent: 1,
    create: 1,
    book: 1,
    refunds: 0,
    cancel: 0,
    acceptCancel: 0,
    rejectCancel: 0,
  });
});
test('ambiguous provider outcomes retain a durable review record without retrying writes', async () => {
  for (const timeoutAt of ['create', 'book'] as const) {
    const h = harness({ timeoutAt });
    await h.service.book('employee', input);
    await h.fulfill(); // نتیجهٔ نامعلوم = پول نگه داشته می‌شود، خطا نیست
    const receipt = await h.receipt();
    assert.equal(receipt.status, 'REVIEW');
    assert.equal(
      receipt.confirmationCode,
      timeoutAt === 'create' ? null : 'ABC',
    );
    assert.equal(h.counts.refunds, 0);
    await h.fulfill();
    assert.equal(h.counts.create, 1);
  }
  for (const [status, expected] of [
    ['booking', 'PROCESSING'],
    ['unknown', 'REVIEW'],
  ] as const) {
    const h = harness({ status });
    await h.service.book('employee', input);
    await h.fulfill();
    assert.equal((await h.receipt()).status, expected);
  }
});

test('definitive create rejection fails the fulfillment so UPG refunds everything', async () => {
  const h = harness({ rejectCreate: true });
  await h.service.book('employee', input);
  await assert.rejects(h.fulfill());
  const receipt = await h.receipt();
  assert.equal(receipt.status, 'REJECTED');
  assert.equal(receipt.refunded, true);
  // برگشت کامل کار خود UPG است، نه سرویس پرواز
  assert.equal(h.counts.refunds, 0);
});

test('reconciliation completes an approved reservation even after the original book timed out', async () => {
  const previousMode = process.env.FLIGHT_MODE;
  process.env.FLIGHT_MODE = 'live';
  try {
    const h = harness({ timeoutAt: 'book' });
    await h.service.book('employee', input);
    await h.fulfill();
    assert.equal((await h.receipt()).status, 'REVIEW');
    assert.equal(h.counts.book, 1);

    await h.service.reconcile();

    assert.equal((await h.receipt()).status, 'CONFIRMED');
    assert.equal(h.counts.book, 2);
  } finally {
    if (previousMode === undefined) delete process.env.FLIGHT_MODE;
    else process.env.FLIGHT_MODE = previousMode;
  }
});

test('changed locked price stops issuance and releases funds once through UPG', async () => {
  const h = harness({ lockedAmount: 1200 });
  await h.service.book('employee', input);
  await h.fulfill();
  const receipt = await h.receipt();
  assert.equal(receipt.status, 'REJECTED');
  assert.equal(receipt.refunded, true);
  assert.equal(h.counts.book, 0);
  assert.equal(h.counts.refunds, 1);
  assert.equal(h.refunded(), 1000n);
  await h.fulfill();
  assert.equal(h.counts.refunds, 1);
});
test('lower locked price refunds only the difference through UPG and still issues', async () => {
  const h = harness({ lockedAmount: 800 });
  await h.service.book('employee', input);
  await h.fulfill();
  const receipt = await h.receipt();
  assert.equal(receipt.status, 'CONFIRMED');
  assert.equal(receipt.refunded, false);
  assert.equal(receipt.amount, 800);
  assert.equal(h.counts.book, 1);
  assert.equal(h.counts.refunds, 1);
  assert.equal(h.refunded(), 200n);
});
test('definitive rejection refunds once and repeated fulfillment does not refund again', async () => {
  const h = harness({ status: 'rejected' });
  await h.service.book('employee', input);
  await h.fulfill();
  assert.equal((await h.receipt()).refunded, true);
  await h.fulfill();
  assert.equal(h.counts.refunds, 1);
  assert.equal(h.refunded(), 1000n);
});

test('HTTP adapter uses the documented paths and preserves return legs, passengers and tickets', async () => {
  const originalFetch = globalThis.fetch;
  const env = { ...process.env };
  delete process.env.GRS_CLIENT_TOKEN_BASE64;
  process.env.FLIGHT_MODE = 'live';
  process.env.GRS_CLIENT_TOKEN = 'https://example.invalid/-$fixture';
  process.env.FLIGHT_CURRENCY = 'IRR';
  process.env.FLIGHT_URL = 'https://example.invalid/flight';
  const calls: { url: string; body: Record<string, unknown> | null }[] = [];
  globalThis.fetch = (async (url: URL, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), body });
    assert.equal(
      (init.headers as Record<string, string>)['Client-Token'],
      'https://example.invalid/-$fixture',
    );
    assert.equal(new Headers(init.headers).has('Auth-Token'), false);
    const reserve = {
      confirmation_code: 'ABC',
      status: 'booked',
      total_guest_price: 1000,
      passengers: [{ id: 1, first_name_en: 'Ali', last_name_en: 'Ahmadi' }],
      tickets: [
        {
          id: 10,
          passenger_id: 1,
          pnr_code: 'PNR1',
          ticket_number: '1234',
          route_direction: 'went',
        },
      ],
    };
    return new Response(JSON.stringify({ code: 200, value: { reserve } }), {
      status: 200,
    });
  }) as typeof fetch;
  try {
    const provider = new FlightProvider();
    const paired = {
      ...offer,
      returning: {
        ...offer.departure,
        key: 'return-key',
        origin: 'MHD',
        destination: 'THR',
      },
    };
    const result = await provider.create(paired, input);
    assert.ok(calls[0].url.endsWith('/flight/api/v2/reserves/create'));
    assert.deepEqual(calls[0].body?.['flight_keys'], [
      'flight-key',
      'return-key',
    ]);
    assert.ok(calls[0].body?.['returned_flight']);
    assert.equal(
      (calls[0].body?.['passengers'] as Array<{ nationality: string }>)[0]
        .nationality,
      'IR',
    );
    assert.equal(result.totalAmount, 1000);
    assert.deepEqual(result.tickets[0], {
      id: 10,
      number: '1234',
      pnr: 'PNR1',
      passengerName: 'Ali Ahmadi',
      direction: 'went',
    });
    await provider.book('ABC');
    assert.deepEqual(calls[1].body, { confirmation_code: 'ABC' });
    await provider.inquiry('ABC');
    assert.ok(calls[2].url.endsWith('/reserves/ABC/inquiry'));
    await assert.rejects(provider.inquiry('another-id'));
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ code: 200, value: null }), {
        status: 200,
      })) as typeof fetch;
    assert.deepEqual(await provider.search(search), []);
    let attempts = 0;
    globalThis.fetch = (async () => {
      attempts++;
      throw new Error('secret-provider-body');
    }) as typeof fetch;
    await assert.rejects(
      provider.book('ABC'),
      (error) =>
        error instanceof Error &&
        !error.message.includes('secret-provider-body'),
    );
    assert.equal(attempts, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of [
      'FLIGHT_MODE',
      'GRS_CLIENT_TOKEN_BASE64',
      'GRS_CLIENT_TOKEN',
      'FLIGHT_CURRENCY',
      'FLIGHT_URL',
    ]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  }
});

test('supplier airline catalog names reach both legs, override static names and share the rules cache', async () => {
  const provider = new FlightProvider();
  const requests: string[] = [];
  // Stub the transport only: exercise search mapping and catalog/rule resolution together.
  const transport = provider as unknown as {
    request: (path: string) => Promise<Record<string, unknown>>;
  };
  transport.request = async (path) => {
    requests.push(path);
    if (path === '/api/v1/airlines')
      return {
        airlines: [
          { id: 1, iata: ' ir ', name: 'نام رسمی ایران ایر' },
          { id: 9, iata: 'J1', name: 'هواپیمایی معراج' },
          { iata: 'NEW', name: 'ایرلاین جدید' },
          { iata: 'LAT', name: ' ', latin_name: 'Latin Airline' },
        ],
      };
    if (path.includes('cancellation-rules')) return { cancellation_rules: [] };
    return {
      flights: [
        {
          ...raw[0],
          return_flight: {
            ...leg,
            origin: 'MHD',
            destination: 'THR',
            departure_time: '2090-01-03 20:00:00',
            routes: [{ ...leg.routes[0], airline: 'J1' }],
          },
        },
      ],
    };
  };
  const previousCurrency = process.env.FLIGHT_CURRENCY;
  process.env.FLIGHT_CURRENCY = 'IRR';
  try {
    const result = await provider.search({
      ...search,
      returnDate: '2090-01-03',
    });
    assert.equal(result[0].departure.airline, 'IR');
    assert.equal(result[0].departure.airlineName, 'نام رسمی ایران ایر');
    assert.equal(result[0].returning?.airline, 'J1');
    assert.equal(result[0].returning?.airlineName, 'هواپیمایی معراج');
    await provider.search({ ...search, returnDate: '2090-01-03' });
    await provider.cancellationRules(' ir ', 'Y');
    assert.equal(requests.filter((p) => p === '/api/v1/airlines').length, 1);
    assert.ok(requests.some((p) => p.includes('airline_id=1')));
  } finally {
    if (previousCurrency === undefined) delete process.env.FLIGHT_CURRENCY;
    else process.env.FLIGHT_CURRENCY = previousCurrency;
  }
});

test('catalog failure preserves search results for the existing display fallback', async () => {
  const provider = new FlightProvider();
  const transport = provider as unknown as {
    request: (path: string) => Promise<Record<string, unknown>>;
  };
  transport.request = async (path) => {
    if (path === '/api/v1/airlines') throw new Error('catalog unavailable');
    return { flights: raw };
  };
  const previousCurrency = process.env.FLIGHT_CURRENCY;
  process.env.FLIGHT_CURRENCY = 'IRR';
  try {
    assert.deepEqual(await provider.search(search), [offer]);
  } finally {
    if (previousCurrency === undefined) delete process.env.FLIGHT_CURRENCY;
    else process.env.FLIGHT_CURRENCY = previousCurrency;
  }
});

test('provider write failures are ambiguous (BadGateway), never a rejection, unless 422 or an explicit reserve status', async () => {
  const originalFetch = globalThis.fetch;
  const previousMode = process.env.FLIGHT_MODE;
  const previousCurrency = process.env.FLIGHT_CURRENCY;
  const previousUrl = process.env.FLIGHT_URL;
  const previousToken = process.env.GRS_CLIENT_TOKEN;
  process.env.FLIGHT_MODE = 'live';
  process.env.FLIGHT_CURRENCY = 'IRR';
  process.env.FLIGHT_URL = 'https://example.invalid/flight';
  process.env.GRS_CLIENT_TOKEN = 'token';
  const respond = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status });
  try {
    // 1) 429 after the supplier may already have committed -> ambiguous, NOT rejected
    globalThis.fetch = (async () =>
      respond(429, { code: 429, message: 'rate limited' })) as typeof fetch;
    let provider = new FlightProvider();
    await assert.rejects(
      () => provider.book('ABC', 'quote'),
      (err: unknown) => {
        assert.ok(err instanceof BadGatewayException);
        assert.ok(!(err instanceof FlightProviderRejectedException));
        return true;
      },
    );
    // 2) 409 duplicate -> ambiguous as well
    globalThis.fetch = (async () =>
      respond(409, { code: 409, message: 'duplicate' })) as typeof fetch;
    await assert.rejects(
      () => provider.book('ABC', 'quote'),
      (err: unknown) => err instanceof BadGatewayException,
    );
    // 3) app-level error body with 200 and no reserve.status -> ambiguous
    globalThis.fetch = (async () =>
      respond(200, {
        code: 500,
        message: 'inventory',
        errors: [{ name: 'inventory' }],
      })) as typeof fetch;
    await assert.rejects(
      () => provider.book('ABC', 'quote'),
      (err: unknown) => err instanceof BadGatewayException,
    );
    // 4) 422 validation -> definitive rejection
    globalThis.fetch = (async () =>
      respond(422, {
        code: 422,
        message: 'invalid passenger',
      })) as typeof fetch;
    await assert.rejects(
      () => provider.book('ABC', 'quote'),
      (err: unknown) => err instanceof FlightProviderRejectedException,
    );
    // 5) explicit reserve.status in the body is authoritative -> returned, not thrown
    globalThis.fetch = (async () =>
      respond(200, {
        code: 200,
        value: { reserve: { confirmation_code: 'ABC', status: 'rejected' } },
      })) as typeof fetch;
    provider = new FlightProvider();
    const result = await provider.book('ABC', 'quote');
    assert.equal(result.status, 'rejected');
    assert.equal(result.confirmationCode, 'ABC');
    // 6) transport timeout (no body at all) -> ambiguous BadGateway on writes AND reads;
    //    a GET that answers HTTP 500 with a body is a clean read failure -> ServiceUnavailable
    globalThis.fetch = (async () => {
      throw new Error('terminated');
    }) as typeof fetch;
    await assert.rejects(
      () => provider.book('ABC', 'quote'),
      (err: unknown) => err instanceof BadGatewayException,
    );
    globalThis.fetch = (async () =>
      respond(404, { code: 404, message: 'not found' })) as typeof fetch;
    await assert.rejects(
      () => provider.airlines(),
      (err: unknown) => err instanceof ServiceUnavailableException,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (previousMode === undefined) delete process.env.FLIGHT_MODE;
    else process.env.FLIGHT_MODE = previousMode;
    if (previousCurrency === undefined) delete process.env.FLIGHT_CURRENCY;
    else process.env.FLIGHT_CURRENCY = previousCurrency;
    if (previousUrl === undefined) delete process.env.FLIGHT_URL;
    else process.env.FLIGHT_URL = previousUrl;
    if (previousToken === undefined) delete process.env.GRS_CLIENT_TOKEN;
    else process.env.GRS_CLIENT_TOKEN = previousToken;
  }
});

test('reversed order stays consistent: rejected first, a late booked inquiry never resurrects or double-refunds', async () => {
  const previousMode = process.env.FLIGHT_MODE;
  process.env.FLIGHT_MODE = 'live';
  try {
    const opts = {
      timeoutAt: 'book' as const,
      inquiryStatus: 'rejected',
    };
    const { service, counts, refunded, receipt, fulfill } = harness(opts);
    await service.book('employee', input);
    // original book timed out -> REVIEW, no refund, no exception
    await fulfill();
    let r = await receipt();
    assert.equal(r.status, 'REVIEW');
    assert.equal(r.refunded, false);
    // provider inquiry now says rejected -> REJECTED + exactly one refund
    await service.reconcile();
    r = await receipt();
    assert.equal(r.status, 'REJECTED');
    assert.equal(r.refunded, true);
    assert.equal(refunded(), 1000n);
    // reversed order: a late webhook/inquiry claims booked — must not flip the row or refund again
    opts.inquiryStatus = 'booked';
    await service.reconcile();
    r = await receipt();
    assert.equal(r.status, 'REJECTED');
    assert.equal(r.refunded, true);
    assert.equal(refunded(), 1000n);
    assert.equal(counts.refunds, 1);
  } finally {
    if (previousMode === undefined) delete process.env.FLIGHT_MODE;
    else process.env.FLIGHT_MODE = previousMode;
  }
});

test('booked inquiry after a book timeout confirms once; a late rejection then cannot refund', async () => {
  const previousMode = process.env.FLIGHT_MODE;
  process.env.FLIGHT_MODE = 'live';
  try {
    const opts = {
      timeoutAt: 'book' as const,
      inquiryStatus: 'booked',
    };
    const { service, refunded, receipt, fulfill } = harness(opts);
    await service.book('employee', input);
    await fulfill();
    await service.reconcile();
    let r = await receipt();
    assert.equal(r.status, 'CONFIRMED');
    assert.equal(r.refunded, false);
    assert.equal(refunded(), 0n);
    // late rejection arrives after confirmation: status guard keeps CONFIRMED, no refund
    opts.inquiryStatus = 'rejected';
    await service.reconcile();
    r = await receipt();
    assert.equal(r.status, 'CONFIRMED');
    assert.equal(r.refunded, false);
    assert.equal(refunded(), 0n);
  } finally {
    if (previousMode === undefined) delete process.env.FLIGHT_MODE;
    else process.env.FLIGHT_MODE = previousMode;
  }
});

test('cancel request inside 15 minutes is rejected with 409 and never reaches the provider', async () => {
  const previousMode = process.env.FLIGHT_MODE;
  process.env.FLIGHT_MODE = 'live';
  try {
    const { service, counts, receipt } = harness({
      existing: true,
      createdAtAgoMs: 5 * 60_000,
    });
    await assert.rejects(
      () => service.requestCancellation('employee', 'booking', 'note'),
      (err: unknown) =>
        err instanceof ConflictException &&
        /۱۵ دقیقه/.test((err as Error).message),
    );
    assert.equal(counts.cancel, 0);
    const r = await receipt();
    assert.equal(r.status, 'CONFIRMED');
    assert.equal(r.cancelRequest, null);
  } finally {
    if (previousMode === undefined) delete process.env.FLIGHT_MODE;
    else process.env.FLIGHT_MODE = previousMode;
  }
});

test('cancel request after 15 minutes calls the provider once, quotes the penalty and decides atomically', async () => {
  const previousMode = process.env.FLIGHT_MODE;
  process.env.FLIGHT_MODE = 'live';
  try {
    const { service, counts, receipt, refunded } = harness({
      existing: true,
      createdAtAgoMs: 20 * 60_000,
      cancelStatus: 'canceling',
      cancelFee: 300,
      decideStatus: 'canceled',
      inquiryStatus: 'canceling',
      inquiryFee: 300,
    });
    const res = await service.requestCancellation('employee', 'booking', '  ');
    assert.deepEqual(res, { requested: true });
    assert.equal(counts.cancel, 1);
    const quoted = await receipt();
    assert.equal(quoted.status, 'CANCEL_REQUESTED');
    assert.equal(quoted.cancelRequest?.status, 'PENDING');
    assert.equal(quoted.cancelRequest?.autoUpdate, true);
    assert.equal(quoted.cancelRequest?.penalty, 300);
    const createdAt = quoted.cancelRequest?.createdAt;
    assert.ok(createdAt);
    // wrong penalty or stale token is a 409
    await assert.rejects(
      () =>
        service.decideCancellation('employee', 'booking', true, 999, createdAt),
      (err: unknown) => err instanceof ConflictException,
    );
    assert.equal(counts.acceptCancel, 0);
    // accept with the quoted penalty -> provider accept -> canceled + refund of amount-fee
    const decided = await service.decideCancellation(
      'employee',
      'booking',
      true,
      300,
      createdAt,
    );
    assert.deepEqual(decided, { submitted: true });
    assert.equal(counts.acceptCancel, 1);
    const done = await receipt();
    assert.equal(done.status, 'CANCELED');
    assert.equal(done.refunded, true);
    assert.equal(done.cancelRequest?.status, 'APPROVED');
    assert.equal(done.cancelRequest?.penalty, 300);
    assert.equal(refunded(), 700n);
    // repeated decision is a conflict, no second provider call, no second refund
    await assert.rejects(
      () =>
        service.decideCancellation('employee', 'booking', true, 300, createdAt),
      (err: unknown) => err instanceof ConflictException,
    );
    assert.equal(counts.acceptCancel, 1);
    assert.equal(refunded(), 700n);
  } finally {
    if (previousMode === undefined) delete process.env.FLIGHT_MODE;
    else process.env.FLIGHT_MODE = previousMode;
  }
});

test('declining the penalty returns the booking to CONFIRMED without refund', async () => {
  const previousMode = process.env.FLIGHT_MODE;
  process.env.FLIGHT_MODE = 'live';
  try {
    const { service, counts, receipt, refunded } = harness({
      existing: true,
      createdAtAgoMs: 20 * 60_000,
      cancelStatus: 'canceling',
      cancelFee: 300,
      decideStatus: 'booked',
      inquiryStatus: 'canceling',
      inquiryFee: 300,
    });
    await service.requestCancellation('employee', 'booking', '');
    const quoted = await receipt();
    const createdAt = quoted.cancelRequest?.createdAt as string;
    await service.decideCancellation(
      'employee',
      'booking',
      false,
      300,
      createdAt,
    );
    assert.equal(counts.rejectCancel, 1);
    const back = await receipt();
    assert.equal(back.status, 'CONFIRMED');
    assert.equal(back.refunded, false);
    assert.equal(back.cancelRequest?.status, 'REJECTED');
    assert.equal(refunded(), 0n);
  } finally {
    if (previousMode === undefined) delete process.env.FLIGHT_MODE;
    else process.env.FLIGHT_MODE = previousMode;
  }
});

test('reconciliation quotes a pending flight cancel from inquiry (canceling + fee)', async () => {
  const previousMode = process.env.FLIGHT_MODE;
  process.env.FLIGHT_MODE = 'live';
  try {
    const opts = {
      existing: true as const,
      createdAtAgoMs: 20 * 60_000,
      cancelError: true,
      inquiryStatus: 'canceling',
      inquiryFee: 250,
    };
    const { service, counts, receipt } = harness(opts);
    await service.requestCancellation('employee', 'booking', '');
    assert.equal(counts.cancel, 1);
    let r = await receipt();
    assert.equal(r.status, 'CANCEL_REQUESTED');
    assert.equal(r.cancelRequest?.penalty, undefined);
    // cancel POST timed out (ambiguous) — the 30s reconcile picks up the quote via inquiry
    await service.reconcile();
    r = await receipt();
    assert.equal(r.status, 'CANCEL_REQUESTED');
    assert.equal(r.cancelRequest?.status, 'PENDING');
    assert.equal(r.cancelRequest?.penalty, 250);
    assert.equal(counts.cancel, 1, 'reconcile must not replay the cancel POST');
  } finally {
    if (previousMode === undefined) delete process.env.FLIGHT_MODE;
    else process.env.FLIGHT_MODE = previousMode;
  }
});

test('non-live cancel stays manual (SUPPORT phase) and never calls the provider', async () => {
  const previousMode = process.env.FLIGHT_MODE;
  delete process.env.FLIGHT_MODE;
  try {
    const { service, counts, receipt } = harness({
      existing: true,
      createdAtAgoMs: 20 * 60_000,
    });
    await service.requestCancellation('employee', 'booking', 'note');
    assert.equal(counts.cancel, 0);
    const r = await receipt();
    assert.equal(r.status, 'CANCEL_REQUESTED');
    assert.equal(r.cancelRequest?.autoUpdate, undefined);
    assert.equal(r.cancelRequest?.status, 'PENDING');
    assert.equal(r.cancelNote, 'note');
  } finally {
    if (previousMode === undefined) delete process.env.FLIGHT_MODE;
    else process.env.FLIGHT_MODE = previousMode;
  }
});
