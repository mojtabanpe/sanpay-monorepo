import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SmsService } from '../src/app/auth/sms.service';
import {
  cardPayoutCreditedBackSms,
  cardPayoutRequestedSms,
  cardPayoutSucceededSms,
  flightConfirmedSms,
  flightPriceDiffRefundSms,
  flightRejectedRefundSms,
  flightReviewSms,
  hotelCancelRejectedSms,
  hotelCancelRequestedSms,
  hotelCanceledOrRejectedSms,
  hotelConfirmedSms,
  hotelOfflineConfirmedSms,
  hotelPendingSms,
  lateGatewayWalletCreditSms,
  sanitizeSmsText,
  walletRefundSms,
} from '../src/app/auth/status-sms';
import { HotelCancelService } from '../src/app/tourism/hotel-cancel.service';
import { TourismWebhookService } from '../src/app/tourism/tourism-webhook.service';
import { CardRefundService } from '../src/app/upg/card-refund.service';
import { FlightsService } from '../src/app/tourism/flights/flights.service';

const FORBIDDEN_RE =
  /هتل[‌\s]*یار|اقامت[‌\s]*(۲۴|24|٢٤)|تومن|hotelyar|worldgds|eghamat|\bgrs\b|toman/i;

function makeCapturingSms() {
  const sent: { phone: string; text: string }[] = [];
  const sms = {
    notifyTourism(phone: string, n: any) {
      sent.push({ phone, text: [n.event, n.ref, n.amount].join(' ') });
    },
    notifyPlainText(phone: string, text: string) {
      sent.push({ phone, text: sanitizeSmsText(text) });
    },
  } as unknown as SmsService;
  return { sms, sent };
}

async function flushMicrotasks() {
  await new Promise((r) => setTimeout(r, 15));
}

// ─── 1. SmsService bulk / console / fallback / OTP preservation ──────────────

test('SmsService.sendPlainText posts to sms.ir v1/send/bulk with default line 1000910100', async () => {
  const prevMode = process.env.SMS_MODE;
  const prevKey = process.env.SMSIR_API_KEY;
  const prevLine = process.env.SMSIR_LINE_NUMBER;
  const origFetch = globalThis.fetch;

  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify({ status: 1, message: 'موفق' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    process.env.SMS_MODE = 'smsir';
    process.env.SMSIR_API_KEY = 'test-api-key';
    delete process.env.SMSIR_LINE_NUMBER;

    const svc = new SmsService();
    await svc.sendPlainText(
      '09121234567',
      flightReviewSms({ referenceNo: 'ABC' }),
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.sms.ir/v1/send/bulk');
    assert.equal(calls[0].init.method, 'POST');
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers['X-API-KEY'], 'test-api-key');
    const body = JSON.parse(String(calls[0].init.body));
    assert.deepEqual(body, {
      lineNumber: 1000910100,
      messageText:
        'سامانه صنعت پی\nرزرو پرواز شما (پیگیری ABC) ثبت شده و در حال بررسی و استعلام نهایی است.\nجهان صنعت پویا\nلغو 11',
      mobiles: ['09121234567'],
    });

    // خط سفارشی از env
    process.env.SMSIR_LINE_NUMBER = '3000123456';
    await svc.sendPlainText('09121234567', 'صنعت‌پی: تست خط');
    const body2 = JSON.parse(String(calls[1].init.body));
    assert.equal(body2.lineNumber, 3000123456);
  } finally {
    globalThis.fetch = origFetch;
    if (prevMode === undefined) delete process.env.SMS_MODE;
    else process.env.SMS_MODE = prevMode;
    if (prevKey === undefined) delete process.env.SMSIR_API_KEY;
    else process.env.SMSIR_API_KEY = prevKey;
    if (prevLine === undefined) delete process.env.SMSIR_LINE_NUMBER;
    else process.env.SMSIR_LINE_NUMBER = prevLine;
  }
});

test('SmsService.sendPlainText in SMS_MODE=console never calls fetch', async () => {
  const prevMode = process.env.SMS_MODE;
  const origFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = (async () => {
    called = true;
    throw new Error('should not call fetch');
  }) as typeof fetch;

  try {
    process.env.SMS_MODE = 'console';
    const svc = new SmsService();
    await svc.sendPlainText('09120000000', 'صنعت‌پی: تست کنسول');
    assert.equal(called, false);
  } finally {
    globalThis.fetch = origFetch;
    if (prevMode === undefined) delete process.env.SMS_MODE;
    else process.env.SMS_MODE = prevMode;
  }
});

test('SmsService.notifyPlainText is non-blocking and swallows sms.ir failures', async () => {
  const prevMode = process.env.SMS_MODE;
  const prevKey = process.env.SMSIR_API_KEY;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('network down');
  }) as typeof fetch;

  try {
    process.env.SMS_MODE = 'smsir';
    process.env.SMSIR_API_KEY = 'test-key';
    const svc = new SmsService();
    assert.doesNotThrow(() =>
      svc.notifyPlainText('09120000000', 'صنعت‌پی: پیامک تستی'),
    );
    await flushMicrotasks();
  } finally {
    globalThis.fetch = origFetch;
    if (prevMode === undefined) delete process.env.SMS_MODE;
    else process.env.SMS_MODE = prevMode;
    if (prevKey === undefined) delete process.env.SMSIR_API_KEY;
    else process.env.SMSIR_API_KEY = prevKey;
  }
});

test('SmsService.sendOtp keeps using v1/send/verify unchanged', async () => {
  const prevMode = process.env.SMS_MODE;
  const prevKey = process.env.SMSIR_API_KEY;
  const origFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ status: 1 }), { status: 200 });
  }) as typeof fetch;

  try {
    process.env.SMS_MODE = 'smsir';
    process.env.SMSIR_API_KEY = 'test-key';
    const svc = new SmsService();
    await svc.sendOtp('09120000000', '123456');
    assert.deepEqual(urls, ['https://api.sms.ir/v1/send/verify']);
  } finally {
    globalThis.fetch = origFetch;
    if (prevMode === undefined) delete process.env.SMS_MODE;
    else process.env.SMS_MODE = prevMode;
    if (prevKey === undefined) delete process.env.SMSIR_API_KEY;
    else process.env.SMSIR_API_KEY = prevKey;
  }
});

// ─── 2. Brand & anti-leak check across all message templates ─────────────────

test('travel notices use the signed format and unrelated payments keep their existing text', () => {
  const messages = [
    hotelConfirmedSms({
      hotelName: 'اسپیناس',
      referenceNo: 'REF1',
      amount: 15_000_000,
    }),
    hotelConfirmedSms({
      hotelName: 'اسپیناس',
      referenceNo: 'REF1',
      amount: 14_000_000,
      saving: 1_000_000,
    }),
    hotelPendingSms({
      hotelName: 'درویشی',
      referenceNo: 'REF2',
      amount: 12_000_000,
    }),
    hotelOfflineConfirmedSms({ hotelName: 'درویشی', referenceNo: 'REF2' }),
    hotelCancelRequestedSms({ hotelName: 'درویشی', referenceNo: 'REF2' }),
    hotelCancelRejectedSms({ hotelName: 'درویشی', referenceNo: 'REF2' }),
    hotelCanceledOrRejectedSms({
      hotelName: 'درویشی',
      referenceNo: 'REF2',
      status: 'CANCELED',
      refunded: 12_000_000,
    }),
    hotelCanceledOrRejectedSms({
      hotelName: 'درویشی',
      referenceNo: 'REF2',
      status: 'REJECTED',
      refunded: 12_000_000,
    }),
    flightConfirmedSms({ referenceNo: 'PNR123', amount: 25_000_000 }),
    flightReviewSms({ referenceNo: 'PNR123' }),
    flightRejectedRefundSms({ referenceNo: 'PNR123', amount: 25_000_000 }),
    flightPriceDiffRefundSms({ referenceNo: 'PNR123', amount: 500_000 }),
    walletRefundSms({ purpose: 'HOTEL', amount: 10_000_000 }),
    walletRefundSms({ purpose: 'FLIGHT', amount: 20_000_000 }),
    hotelPendingSms({
      hotelName: 'هتل‌یار اقامت۲۴ تومن WorldGDS GRS',
      referenceNo: 'REF3',
      amount: 1000,
      saving: 10,
    }),
    hotelCanceledOrRejectedSms({
      hotelName: 'درویشی',
      referenceNo: 'REF2',
      status: 'CANCELED',
      refunded: 0,
    }),
    lateGatewayWalletCreditSms({ purpose: 'HOTEL', amount: 5000 }),
    lateGatewayWalletCreditSms({ purpose: 'FLIGHT', amount: 5000 }),
  ];

  for (const msg of messages) {
    assert.match(msg, /^سامانه صنعت پی\n[^\r\n]+\nجهان صنعت پویا\nلغو 11$/);
    assert.doesNotMatch(msg, FORBIDDEN_RE);
    assert.doesNotMatch(msg, /صنعت‌پی:/);
    assert.equal(sanitizeSmsText(msg), msg);
  }

  const otherMessages = [
    walletRefundSms({ purpose: 'STORE', amount: 3_000_000 }),
    lateGatewayWalletCreditSms({ amount: 5_000_000 }),
    cardPayoutRequestedSms({ amount: 8_000_000 }),
    cardPayoutSucceededSms({ amount: 8_000_000 }),
    cardPayoutCreditedBackSms({ amount: 8_000_000 }),
  ];

  for (const msg of otherMessages) {
    assert.match(msg, /صنعت‌پی/, `missing brand in: ${msg}`);
    assert.doesNotMatch(
      msg,
      FORBIDDEN_RE,
      `supplier/gateway leaked in: ${msg}`,
    );
  }

  assert.equal(
    sanitizeSmsText(
      'رزرو از سمت هتل‌یار و اقامت۲۴ و درگاه تومن با WorldGDS/GRS',
    ),
    'رزرو از سمت هتل و هتل و درگاه پرداخت با هتل/هتل',
  );
});

// ─── 3. Hotel cancel request, reject, offline confirm, and cancel/refund SMS ─

test('HotelCancelService & TourismWebhookService send single SMS per transition without duplicates', async () => {
  const { sms, sent } = makeCapturingSms();
  const booking: any = {
    id: 'b1',
    employeeId: 'emp1',
    provider: 'hy',
    providerReserveId: '777',
    referenceNo: 'HY-777',
    hotelName: 'پارسیان',
    createdAt: new Date(Date.now() - 900_000),
    checkin: new Date('2099-05-01T00:00:00Z'),
    amount: 10_000_000n,
    payable: 10_000_000n,
    status: 'PENDING',
    allocationId: 'alloc1',
    transactionId: 'tx1',
    intentId: null,
    refundedAmount: null,
  };
  let reqRow: any = null;
  const events = new Map<string, any>();

  const db: any = {
    employee: {
      findUnique: async ({ where }: any) =>
        where.id === 'emp1' ? { phone: '09121112233' } : null,
    },
    gdsWebhookEvent: {
      findUnique: async ({ where }: any) => {
        const k = where.action_reservationId_changeId;
        return (
          events.get(`${k.action}:${k.reservationId}:${k.changeId}`) ?? null
        );
      },
      create: async ({ data }: any) => {
        const key = `${data.action}:${data.reservationId}:${data.changeId}`;
        const row = { id: key, ...data };
        events.set(key, row);
        return row;
      },
      upsert: async ({ where, create }: any) => {
        const k = where.action_reservationId_changeId;
        const key = `${k.action}:${k.reservationId}:${k.changeId}`;
        const existing = events.get(key) ?? { id: key, ...create };
        events.set(key, existing);
        return existing;
      },
      update: async ({ where, data }: any) => {
        const e = events.get(where.id);
        if (e) Object.assign(e, data);
        return e;
      },
    },
    hotelBooking: {
      findFirst: async () => ({ ...booking }),
      findUnique: async () => ({ ...booking }),
      update: async ({ data }: any) => {
        Object.assign(booking, data);
        return { ...booking };
      },
      updateMany: async ({ where, data }: any) => {
        if (
          where.status?.notIn &&
          where.status.notIn.includes(booking.status)
        ) {
          return { count: 0 };
        }
        if (
          typeof where.status === 'string' &&
          booking.status !== where.status
        ) {
          return { count: 0 };
        }
        if (where.refundedAmount === null && booking.refundedAmount !== null) {
          return { count: 0 };
        }
        Object.assign(booking, data);
        return { count: 1 };
      },
    },
    hotelCancelRequest: {
      create: async ({ data }: any) => {
        reqRow = {
          id: 'cr1',
          status: 'PENDING',
          createdAt: new Date(),
          decidedAt: null,
          note: null,
          refundAmount: null,
          ...data,
        };
        return { ...reqRow };
      },
      findUnique: async () =>
        reqRow ? { ...reqRow, booking: { ...booking } } : null,
      updateMany: async ({ where, data }: any) => {
        if (!reqRow || reqRow.status !== where.status) return { count: 0 };
        Object.assign(reqRow, data);
        return { count: 1 };
      },
    },
    walletAllocation: {
      findUnique: async () => ({ id: 'alloc1', spent: 10_000_000n }),
      findUniqueOrThrow: async () => ({ id: 'alloc1', spent: 10_000_000n }),
      update: async () => ({}),
    },
    transaction: { create: async () => ({}) },
    $transaction: async (fn: any) => fn(db),
  };

  const webhook = new TourismWebhookService(db, {} as any, sms);
  const cancels = new HotelCancelService(db, webhook, sms);

  // 1) Offline PENDING -> CONFIRMED
  await webhook.handle({
    action: 'reserve',
    detail: {
      reservationId: 777,
      changeId: 'c1',
      report: { reservationId: 777, externalId: 'HY-777' },
    },
  });
  await flushMicrotasks();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /HOTEL_CONFIRMED/);
  assert.doesNotMatch(sent[0].text, FORBIDDEN_RE);

  // 2) Duplicate reserve on already CONFIRMED -> no duplicate SMS
  await webhook.handle({
    action: 'reserve',
    detail: {
      reservationId: 777,
      changeId: 'c2',
      report: { reservationId: 777, externalId: 'HY-777' },
    },
  });
  await flushMicrotasks();
  assert.equal(sent.length, 1);

  // 3) Employee cancel request -> 1 SMS
  await cancels.request('emp1', 'b1');
  await flushMicrotasks();
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /HOTEL_CANCEL_REQUESTED/);

  // 4) Admin reject cancel request -> 1 SMS
  await cancels.reject('cr1', 'admin1', 'رد شد');
  await flushMicrotasks();
  assert.equal(sent.length, 3);
  assert.match(sent[2].text, /HOTEL_CANCEL_REJECTED/);

  // 5) Provider cancel with full refund -> 1 SMS including refund amount
  const cancelEvidence = {
    reservationId: '777',
    report: { reservationId: 777, externalId: 'HY-777' },
  };
  await webhook.applyProviderCancel(
    { ...booking },
    { kind: 'refund', refund: 10_000_000n, reason: 'رزرو از سمت هتل لغو شد' },
    'test',
    cancelEvidence,
  );
  await flushMicrotasks();
  assert.equal(sent.length, 4);
  assert.match(sent[3].text, /HOTEL_CANCELED/);
  assert.match(sent[3].text, /10000000/);
  assert.doesNotMatch(sent[3].text, FORBIDDEN_RE);

  // 6) Duplicate cancel -> 0 additional SMS
  await webhook.applyProviderCancel(
    { ...booking },
    { kind: 'refund', refund: 10_000_000n, reason: 'رزرو از سمت هتل لغو شد' },
    'test-dup',
    cancelEvidence,
  );
  await flushMicrotasks();
  assert.equal(sent.length, 4);
});

// ─── 4. CardPayout (request, succeeded, credited back) ─────────────────────────

test('CardRefundService sends SMS on request, succeeded, and credited-back without duplicates', async () => {
  const { sms, sent } = makeCapturingSms();
  const refundRow: any = {
    id: 'rf1',
    employeeId: 'emp1',
    gatewayPaymentId: 'gp1',
    gateway: 'toman',
    amount: 5_000_000n,
    status: 'SUBMITTING',
    trackerId: 'trk1',
    ref: null,
  };
  const db: any = {
    employee: {
      findUnique: async () => ({ phone: '09129998877' }),
    },
    gatewayRefund: {
      findUnique: async () => ({ ...refundRow }),
      updateMany: async ({ where, data }: any) => {
        if (!where.status.in.includes(refundRow.status)) return { count: 0 };
        Object.assign(refundRow, data);
        return { count: 1 };
      },
    },
    gatewayPayment: { update: async () => ({}) },
    walletDefinition: { findFirst: async () => ({ id: 'def-personal' }) },
    walletAllocation: {
      findFirst: async () => ({ id: 'alloc-p', cap: 0n, spent: 0n }),
      update: async () => ({}),
    },
    transaction: { create: async () => ({}) },
    $transaction: async (fn: any) => fn(db),
  };

  const service = new CardRefundService(
    db,
    { get: () => null, all: () => [] } as any,
    sms,
  );

  // resolveManually -> succeeded
  await service.resolveManually(
    'rf1',
    'succeeded',
    'ok',
    async () => undefined,
  );
  await flushMicrotasks();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /5,000,000 ریال/);
  assert.match(sent[0].text, /کارت بانکی شما واریز شد/);
  assert.doesNotMatch(sent[0].text, FORBIDDEN_RE);

  // reset and test failed -> credited back
  refundRow.status = 'UNKNOWN';
  await service.resolveManually(
    'rf1',
    'failed',
    'bank failed',
    async () => undefined,
  );
  await flushMicrotasks();
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /کیف پول شخصی شما برگشت/);
  assert.doesNotMatch(sent[1].text, FORBIDDEN_RE);
});

// ─── 5. FlightsService (confirmed, rejected+refund) ──────────────────────────

test('FlightsService sends SMS on ticket issued and on rejection refund', async () => {
  const { sms, sent } = makeCapturingSms();
  const booking: any = {
    id: 'fl1',
    employeeId: 'emp1',
    status: 'PROCESSING',
    refunded: false,
    amount: 20_000_000n,
    confirmationCode: 'PNR-999',
    cancelRequestedAt: null,
    cancelNote: null,
    cancelPhase: null,
    cancelFee: null,
    cancelDecidedAt: null,
    createdAt: new Date(Date.now() - 20 * 60_000),
    allocationId: 'alloc1',
    transactionId: 'tx1',
    intentId: null,
  };
  const db: any = {
    employee: { findUnique: async () => ({ phone: '09123334455' }) },
    flightBooking: {
      findUnique: async () => ({ ...booking }),
      findUniqueOrThrow: async () => ({ ...booking }),
      findFirst: async () => ({ ...booking }),
      updateMany: async ({ where, data }: any) => {
        const allowed = Array.isArray(where.status?.in)
          ? where.status.in.includes(booking.status)
          : where.status === booking.status;
        if (!allowed) return { count: 0 };
        if (where.refunded === false && booking.refunded) return { count: 0 };
        Object.assign(booking, data);
        return { count: 1 };
      },
    },
    walletAllocation: { update: async () => ({}) },
    transaction: { create: async () => ({}) },
    $transaction: async (fn: any) => fn(db),
  };

  const flights = new FlightsService(db, {} as any, {} as any, {} as any, sms);

  // Confirmed
  await (flights as any).applyStatus('fl1', {
    status: 'booked',
    confirmationCode: 'PNR-999',
    tickets: [],
  });
  await flushMicrotasks();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /FLIGHT_CONFIRMED/);
  assert.match(sent[0].text, /PNR-999/);
  await flights.requestCancellation(booking.employeeId, 'fl1', '');
  await flushMicrotasks();
  assert.match(sent.pop()!.text, /FLIGHT_CANCEL_REQUESTED/);
  assert.doesNotMatch(sent[0].text, FORBIDDEN_RE);

  // Duplicate booked -> 0 extra SMS
  await (flights as any).applyStatus('fl1', {
    status: 'booked',
    confirmationCode: 'PNR-999',
    tickets: [],
  });
  await flushMicrotasks();
  assert.equal(sent.length, 1);

  // Reset to PROCESSING -> rejected + refund
  booking.status = 'PROCESSING';
  booking.refunded = false;
  await (flights as any).applyStatus('fl1', {
    status: 'rejected',
    confirmationCode: 'PNR-999',
  });
  await flushMicrotasks();
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /FLIGHT_FAILED/);
  assert.match(sent[1].text, /20000000/);
  assert.doesNotMatch(sent[1].text, FORBIDDEN_RE);
});

test('bulk diagnostics distinguish acceptance, provider rejection and malformed HTTP errors without PII', async (t) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = { ...env, SMS_MODE: 'smsir', SMSIR_API_KEY: 'fixture-only' };
  const sms = new SmsService();
  const logs: string[] = [];
  const log = (msg: string) => logs.push(msg);
  Object.assign((sms as any).logger, { log, warn: log, error: log });
  const phone = '09121234567';
  const responses = [
    Response.json({ status: 1, data: { packId: 'p1' } }),
    Response.json({ status: 7, message: phone }),
    new Response('fixture-only', { status: 503 }),
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  await sms.sendPlainText(phone, 'test');
  await assert.rejects(sms.sendPlainText(phone, 'test'));
  await assert.rejects(sms.sendPlainText(phone, 'test'));
  const output = logs.join(' ');
  assert.match(output, /accepted HTTP=200 status=1 id=p1/);
  assert.match(output, /rejected HTTP=200 status=7/);
  assert.match(output, /HTTP=503 status=invalid-response/);
  assert.doesNotMatch(output, /09121234567|fixture-only/);
});

test('notification template is opt-in, falls back on explicit rejection only and leaves OTP separate', async (t) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = {
    ...env,
    SMS_MODE: 'smsir',
    SMSIR_API_KEY: 'fixture-only',
    SMSIR_NOTIFY_TEMPLATE_ID: '764052',
  };
  delete process.env.SMSIR_NOTIFY_PARAM_NAME;
  const calls: any[] = [];
  const sms = new SmsService();
  const phone = '09121234567';
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, ...JSON.parse(String(init.body)) });
    if (calls.length === 4) throw new Error('timeout');
    return Response.json({
      status: calls.length === 2 ? 7 : 1,
      data: { messageId: 123 },
    });
  });
  await sms.sendPlainText(phone, 'test');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /send\/verify$/);
  assert.equal(calls[0].templateId, 764052);
  assert.deepEqual(calls[0].parameters, [{ name: 'TEXT', value: 'test' }]);
  process.env.SMSIR_NOTIFY_PARAM_NAME = 'NOTICE';
  await sms.sendPlainText(phone, 'test');
  assert.equal(calls[1].parameters[0].name, 'NOTICE');
  assert.match(calls[2].url, /send\/bulk$/);
  await assert.rejects(sms.sendPlainText(phone, 'test'));
  assert.equal(calls.length, 4);
  await sms.sendOtp(phone, '12345');
  assert.notEqual(calls[4].templateId, 764052);
});

test('verify shortens only long labels, preserving Persian clusters and protected values', async (t) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = {
    ...env,
    SMS_MODE: 'smsir',
    SMSIR_API_KEY: 'fixture-only',
    SMSIR_PAYMENT_LINK_TEMPLATE_ID: '12345',
    SMSIR_NOTIFY_TEMPLATE_ID: '764052',
  };
  const sms = new SmsService();
  const calls: any[] = [];
  const logs: string[] = [];
  const capture = (...args: unknown[]) => logs.push(args.join(' '));
  Object.assign((sms as any).logger, {
    log: capture,
    warn: capture,
    error: capture,
  });
  let reject = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, ...JSON.parse(String(init.body)) });
    return Response.json(
      reject
        ? {
            status: 7,
            message:
              'طول رشته بیش از 25 کاراکتر 09121234567 09350001111 654321 fixture-only',
          }
        : { status: 1 },
    );
  });
  const phone = '09121234567';
  const store = 'فروشگاه‌مرکزی ' + 'س'.repeat(30);
  const wallets = ['کیف‌پول کارکنان واحد تولید', 'رفاه', 'سفر'];
  const values = (i: number) =>
    Object.fromEntries(
      calls[i].parameters.map(
        ({ name, value }: { name: string; value: string }) => [name, value],
      ),
    );
  await sms.sendPurchaseOtp(phone, '654321', {
    store,
    price: 1000000000,
    wallets,
  });
  assert.equal(calls[0].mobile, phone);
  assert.equal(calls[0].templateId, 944060);
  assert.equal(values(0).CODE, '654321');
  assert.equal(values(0).PRICE, '1,000,000,000');
  assert.match(values(0).STORE, /^فروشگاه‌مرکزی .*…$/);
  assert.match(values(0).WALLET, /^کیف‌پول.*… \+ 2 مورد دیگر$/);
  assert.ok(values(0).STORE.length <= 25 && values(0).WALLET.length <= 25);
  assert.ok(
    logs.includes(`template=944060 parameter=STORE length=${store.length}`),
  );
  assert.ok(
    logs.includes(
      `template=944060 parameter=WALLET length=${wallets.join('، ').length}`,
    ),
  );

  const exact = 'ب'.repeat(25);
  await sms.sendPurchaseOtp(phone, '654321', {
    store: exact,
    price: 1,
    wallets: ['الف', 'ب'],
  });
  assert.equal(values(1).STORE, exact);
  assert.equal(values(1).WALLET, 'الف، ب');
  const large = Number.MAX_SAFE_INTEGER;
  sms.sendPaymentNotices(phone, 'آ'.repeat(23) + '👩‍💻 تست', [
    {
      walletName: 'ت'.repeat(23) + 'ر‌فاه',
      amount: large,
      remainingAfter: large,
    },
  ]);
  assert.equal(calls[2].templateId, 279643);
  assert.equal(values(2).STORE, 'آ'.repeat(23) + '…');
  assert.equal(values(2).WALLET, 'ت'.repeat(23) + 'ر…');
  assert.equal(values(2).PRICE, '9,007,199,254,740,991 ریال');
  assert.equal(values(2).BALANCE, values(2).PRICE);
  const link = 'https://example.invalid/pay/123456789';
  sms.sendPaymentLink(phone, { store, amount: 500, link });
  assert.equal(values(3).LINK, link);
  assert.equal(values(3).STORE, values(0).STORE);
  const text = 'متن کامل اطلاع‌رسانی تراکنش و پیگیری';
  await sms.sendPlainText(phone, text);
  assert.match(calls[4].url, /send\/bulk$/);
  assert.equal(calls[4].messageText, text);
  await flushMicrotasks();
  logs.length = 0;
  reject = true;
  await assert.rejects(sms.sendPhoneChangeOtp(phone, '654321', '09350001111'));
  assert.equal(calls[5].mobile, phone);
  assert.deepEqual(values(5), { CODE: '654321', NEWPHONE: '09350001111' });
  assert.equal(logs.length, 2);
  for (const log of logs)
    assert.match(log, /^template=\d+ parameter=(CODE|NEWPHONE) length=(6|11)$/);
  process.env.SMS_MODE = 'console';
  await sms.sendOtp(phone, '654321');
  assert.equal(calls.length, 6);
  assert.equal(logs.length, 3);
  assert.match(logs[2], /^SMS console: template=\d+ parameter=CODE length=6$/);
});

import { templates, verifyPayload } from '../src/app/auth/tourism-sms';
test('tourism notices use only Verify with short reference and exact rials', async () => {
  const original = globalThis.fetch,
    env = process.env;
  const calls: any[] = [];
  try {
    process.env = { ...env, SMS_MODE: 'smsir', SMSIR_API_KEY: 'mock' };
    globalThis.fetch = async (url, options) => {
      calls.push({ url, ...JSON.parse(String(options?.body)) });
      return Response.json({ status: 1 });
    };
    const service = new SmsService();
    for (const event of Object.keys(templates) as (keyof typeof templates)[]) {
      delete process.env['SMSIR_' + event + '_TEMPLATE_ID'];
      service.notifyTourism('09120000000', {
        event,
        ref: 'A'.repeat(36),
        amount: 0n,
      });
    }
    await flushMicrotasks();
    assert.deepEqual(
      calls.map((c) => c.templateId),
      [
        849358, 122360, 538731, 176134, 357669, 642016, 217728, 294522, 427929,
        796195, 970206, 431718, 267169,
      ],
    );
    for (const c of calls) {
      assert.equal(c.url, 'https://api.sms.ir/v1/send/verify');
      const extra = [357669, 970206].includes(c.templateId)
        ? 'FEE'
        : [538731, 642016, 427929, 431718].includes(c.templateId)
          ? 'AMOUNT'
          : null;
      assert.deepEqual(c.parameters, [
        { name: 'REF', value: 'A'.repeat(24) },
        ...(extra ? [{ name: extra, value: '0 ریال' }] : []),
      ]);
    }
    process.env.SMSIR_HOTEL_QUOTE_TEMPLATE_ID = '100';
    const n = { event: 'HOTEL_QUOTE' as const, ref: 'REF', amount: 25000n };
    assert.equal(verifyPayload(n)?.templateId, 100);
    assert.equal(verifyPayload(n)?.parameters[1].value, '25000 ریال');
    assert.equal(verifyPayload({ ...n, amount: -1 }), null);
    process.env.SMS_MODE = 'console';
    service.notifyTourism('09120000000', n);
    await flushMicrotasks();
    assert.equal(calls.length, 13);
  } finally {
    globalThis.fetch = original;
    process.env = env;
  }
});

test('console mode logs every tourism send with template id and param length within the 25-char Verify limit', async () => {
  const env = process.env;
  const logs: string[] = [];
  const warns: string[] = [];
  try {
    process.env = { ...env, SMS_MODE: 'console' };
    delete process.env.SMSIR_API_KEY;
    const service = new SmsService();
    const logger = (
      service as unknown as {
        logger: { log: (m: string) => void; warn: (m: string) => void };
      }
    ).logger;
    logger.log = (m: string) => logs.push(m);
    logger.warn = (m: string) => warns.push(m);
    const fetchCalled = { value: false };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalled.value = true;
      return Response.json({ status: 1 });
    }) as typeof fetch;
    try {
      for (const event of Object.keys(
        templates,
      ) as (keyof typeof templates)[]) {
        delete process.env['SMSIR_' + event + '_TEMPLATE_ID'];
        service.notifyTourism('09120000000', {
          event,
          ref: 'booking-' + 'X'.repeat(30),
          amount: 100000000000000000n,
        });
      }
      await flushMicrotasks();
      assert.equal(
        fetchCalled.value,
        false,
        'console mode must not call sms.ir',
      );
      // 7 templates log only REF, 6 templates log REF + FEE/AMOUNT
      assert.equal(
        logs.length,
        7 * 1 + 6 * 2,
        'REF (+amount) param logged per template',
      );
      for (const line of logs) {
        const m = /template=(\d+) parameter=(\w+) length=(\d+)/.exec(line);
        assert.ok(m, `log line has template/parameter/length: ${line}`);
        assert.ok(
          Number(m[3]) <= 25,
          `param ${m[2]} length ${m[3]} exceeds 25`,
        );
      }
      assert.equal(warns.length, 0, 'no over-length parameter warnings');
      // template ids in the log match the resolved templates for the events
      const feeTemplates = logs
        .filter((l) => l.includes('parameter=FEE'))
        .map((l) => Number(/template=(\d+)/.exec(l)?.[1]));
      assert.deepEqual(feeTemplates.sort(), [357669, 970206]);
      const amountTemplates = logs
        .filter((l) => l.includes('parameter=AMOUNT'))
        .map((l) => Number(/template=(\d+)/.exec(l)?.[1]));
      assert.deepEqual(
        amountTemplates.sort(),
        [427929, 431718, 538731, 642016],
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    process.env = env;
  }
});

test('verifyPayload keeps large rial amounts inside the 25-char limit (plain digits, no separators)', () => {
  const env = process.env;
  try {
    process.env = { ...env };
    delete process.env.SMSIR_FLIGHT_CANCELED_TEMPLATE_ID;
    const big = 100000000000000000n; // with separators this would exceed 25 chars
    const payload = verifyPayload({
      event: 'FLIGHT_CANCELED',
      ref: 'PNR-u0St0-443544753',
      amount: big,
    });
    assert.ok(payload);
    assert.equal(payload.parameters[0].value.length <= 25, true);
    const amountParam = payload.parameters[1];
    assert.equal(amountParam.name, 'AMOUNT');
    assert.equal(amountParam.value, '100000000000000000 ریال');
    assert.ok(amountParam.value.length <= 25);
    // every template with an amount param stays within the limit for any safe integer
    for (const event of Object.keys(templates) as (keyof typeof templates)[]) {
      const p = verifyPayload({
        event,
        ref: 'R'.repeat(40),
        amount: Number.MAX_SAFE_INTEGER,
      });
      assert.ok(p, `${event} payload`);
      for (const param of p.parameters)
        assert.ok(
          param.value.length <= 25,
          `${event} ${param.name} too long: ${param.value.length}`,
        );
    }
    // invalid refs and negative amounts are still rejected (no SMS at all)
    assert.equal(
      verifyPayload({ event: 'FLIGHT_CANCELED', ref: '***', amount: 1 }),
      null,
    );
    assert.equal(
      verifyPayload({ event: 'FLIGHT_CANCELED', ref: 'ABC', amount: -5 }),
      null,
    );
  } finally {
    process.env = env;
  }
});
