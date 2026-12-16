import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConflictException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GdsReserveReport } from '../src/app/tourism/providers/hotelyar/gds.types';
import {
  GdsMockClient,
  mockCancelScenario,
} from '../src/app/tourism/providers/hotelyar/gds-mock.client';
import { TourismWebhookService } from '../src/app/tourism/tourism-webhook.service';
import { HotelyarStatusSync } from '../src/app/tourism/hotelyar-status-sync.service';
import { HotelyarRecoveryService } from '../src/app/tourism/hotelyar-recovery.controller';
import { HotelRefundService } from '../src/app/tourism/hotel-refund.service';
import { HotelCancelService } from '../src/app/tourism/hotel-cancel.service';
import { HotelRefundController } from '../src/app/tourism/hotel-refund.controller';
import { AdminJwtGuard } from '../src/app/admin/admin-jwt.guard';
import { UpgService } from '../src/app/upg/upg.service';
import {
  planRefund,
  refundSources,
} from '../src/app/upg/upg-refund-plan';

// ─── گزارش نمونهٔ هتل‌یار ───────────────────────────────────────────────────

function cancelReport(
  price: Record<string, unknown> = {},
  extra: Partial<GdsReserveReport> = {},
): GdsReserveReport {
  return {
    reservationId: 777,
    externalId: 'REF1',
    status: 'Canceled',
    changesLog: [
      { changeId: 9, detail: { price, changes: [{ operation: 1 }] } },
    ],
    ...extra,
  };
}

// ─── DB حافظه‌ای: قفل سریالی + rollback تراکنش + یکتایی اقدام ───────────────

type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((c) => matches(row, c));
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('notIn' in cond) return !cond.notIn.includes(row[key]);
      if ('in' in cond) return cond.in.includes(row[key]);
      if ('not' in cond) return row[key] !== cond.not;
      if ('lt' in cond) return row[key] < cond.lt;
      if ('gte' in cond) return row[key] >= cond.gte;
    }
    return row[key] === cond;
  });
}

function clone<T>(map: Map<string, T>): Map<string, T> {
  return new Map([...map].map(([k, v]) => [k, { ...(v as any) }]));
}

function createDb() {
  const state = {
    bookings: new Map<string, Row>(),
    allocations: new Map<string, Row>(),
    intents: new Map<string, Row>(),
    events: new Map<string, Row>(),
    actions: new Map<string, Row>(),
    cancelRequests: new Map<string, Row>(),
    transactions: [] as Row[],
  };
  let lock: Promise<void> = Promise.resolve();
  let seq = 0;
  const tick = () => new Promise((r) => setImmediate(r));

  const db: any = {
    state,
    hotelBooking: {
      findUnique: async ({ where }: any) => {
        const row = [...state.bookings.values()].find((b) => matches(b, where));
        return row ? { ...row } : null;
      },
      findFirst: async ({ where }: any) => {
        const row = [...state.bookings.values()].find((b) => matches(b, where));
        return row ? { ...row } : null;
      },
      findUniqueOrThrow: async ({ where }: any) => {
        const row = [...state.bookings.values()].find((b) => matches(b, where));
        if (!row) throw new Error('not found');
        return { ...row };
      },
      update: async ({ where, data }: any) =>
        Object.assign(state.bookings.get(where.id)!, data),
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        const { cancelRequests, ...bookingWhere } = where;
        for (const row of state.bookings.values()) {
          const matchingRequest =
            !cancelRequests || [...state.cancelRequests.values()].some(
              (request) => request.bookingId === row.id && matches(request, cancelRequests.some),
            );
          if (matchingRequest && matches(row, bookingWhere)) {
            Object.assign(row, data);
            count++;
          }
        }
        return { count };
      },
    },
    paymentIntent: {
      findUnique: async ({ where }: any) =>
        state.intents.has(where.id) ? { ...state.intents.get(where.id) } : null,
      update: async ({ where, data }: any) => {
        const row = state.intents.get(where.id)!;
        row.refundedAmount += data.refundedAmount.increment;
        return row;
      },
    },
    transaction: {
      findMany: async ({ where }: any) =>
        state.transactions
          .filter(
            (t) =>
              t.intentId === where.intentId && where.type.in.includes(t.type),
          )
          .map((t) => ({
            ...t,
            allocation: state.allocations.get(t.allocationId),
          })),
      create: async ({ data }: any) => {
        const row = { id: `t${++seq}`, createdAt: new Date(), ...data };
        state.transactions.push(row);
        return row;
      },
    },
    walletAllocation: {
      findMany: async ({ where }: any) =>
        where.id.in.map((id: string) => ({ ...state.allocations.get(id) })),
      findUniqueOrThrow: async ({ where }: any) => ({
        ...state.allocations.get(where.id),
      }),
      update: async ({ where, data }: any) => {
        const row = state.allocations.get(where.id)!;
        row.spent -= data.spent.decrement;
        return row;
      },
    },
    gdsWebhookEvent: {
      findUnique: async ({ where }: any) => {
        const k = where.action_reservationId_changeId;
        return (
          state.events.get(`${k.action}|${k.reservationId}|${k.changeId}`) ??
          null
        );
      },
      create: async ({ data }: any) => {
        const row = { id: `e${++seq}`, processedAt: null, error: null, ...data };
        state.events.set(
          `${data.action}|${data.reservationId}|${data.changeId}`,
          row,
        );
        return row;
      },
      upsert: async ({ where, create }: any) => {
        const k = where.action_reservationId_changeId;
        const key = `${k.action}|${k.reservationId}|${k.changeId}`;
        if (!state.events.has(key))
          state.events.set(key, { id: `e${++seq}`, processedAt: null, ...create });
        return state.events.get(key);
      },
      update: async ({ where, data }: any) =>
        Object.assign(
          [...state.events.values()].find((e) => e.id === where.id)!,
          data,
        ),
      findMany: async () => [],
    },
    hotelCancelRequest: {
      findFirst: async ({ where }: { where: Row }) =>
        [...state.cancelRequests.values()].find((row) => matches(row, where)) ?? null,
      findUnique: async ({ where, include }: { where: Row; include?: Row }) => {
        const row = state.cancelRequests.get(where.id);
        return row
          ? { ...row, ...(include?.booking && { booking: state.bookings.get(row.bookingId) }) }
          : null;
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of state.cancelRequests.values()) {
          if (matches(row, where)) {
            Object.assign(row, data);
            count++;
          }
        }
        return { count };
      },
    },
    hotelRefundAction: {
      create: async ({ data }: any) => {
        await tick();
        const dup = [...state.actions.values()].find(
          (a) =>
            a.bookingId === data.bookingId &&
            a.fingerprint === data.fingerprint,
        );
        if (dup) throw Object.assign(new Error('unique'), { code: 'P2002' });
        const row = {
          id: `a${++seq}`,
          result: 'STARTED',
          refunded: null,
          error: null,
          createdAt: new Date(),
          finishedAt: null,
          ...data,
        };
        state.actions.set(row.id, row);
        return { ...row };
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of state.actions.values()) {
          if (matches(row, where)) {
            Object.assign(row, data);
            count++;
          }
        }
        return { count };
      },
      update: async ({ where, data }: any) =>
        Object.assign(state.actions.get(where.id)!, data),
      findUniqueOrThrow: async ({ where }: any) => {
        const k = where.bookingId_fingerprint;
        return [...state.actions.values()].find(
          (a) => a.bookingId === k.bookingId && a.fingerprint === k.fingerprint,
        );
      },
      findMany: async ({ where }: any) =>
        [...state.actions.values()]
          .filter((a) => a.bookingId === where.bookingId)
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((a) => ({ ...a })),
    },
    // سریالی مثل قفل سطری؛ خطا = برگشت همهٔ نوشتن‌ها مثل PostgreSQL
    $transaction: async (fn: (tx: any) => Promise<any>) => {
      const previous = lock;
      let release!: () => void;
      lock = new Promise((resolve) => (release = resolve));
      await previous;
      const snapshot = {
        bookings: clone(state.bookings),
        allocations: clone(state.allocations),
        intents: clone(state.intents),
        cancelRequests: clone(state.cancelRequests),
        transactions: state.transactions.length,
      };
      try {
        return await fn(db);
      } catch (error) {
        state.bookings.clear();
        snapshot.bookings.forEach((v, k) => state.bookings.set(k, v));
        state.allocations.clear();
        snapshot.allocations.forEach((v, k) => state.allocations.set(k, v));
        state.intents.clear();
        snapshot.intents.forEach((v, k) => state.intents.set(k, v));
        state.cancelRequests.clear();
        snapshot.cancelRequests.forEach((v, k) => state.cancelRequests.set(k, v));
        state.transactions.length = snapshot.transactions;
        throw error;
      } finally {
        release();
      }
    },
  };
  return db;
}

/** رزرو ترکیبی: ۴۰۰ از کارت (کیف نقدی) + ۶۰۰ از کیف گردشگری */
function seed(db: any, booking: Partial<Row> = {}) {
  const { state } = db;
  state.allocations.set('welfare', {
    id: 'welfare',
    employeeId: 'emp',
    spent: 600n,
    definition: { name: 'گردشگری', kind: 'WELFARE' },
  });
  state.allocations.set('personal', {
    id: 'personal',
    employeeId: 'emp',
    spent: 400n,
    definition: { name: 'کارت بانکی', kind: 'PERSONAL' },
  });
  state.intents.set('intent', {
    id: 'intent',
    status: 'COMPLETED',
    amount: 1000n,
    gatewayAmount: 400n,
    refundedAmount: 0n,
  });
  const at = new Date('2026-12-13T10:00:00Z');
  state.transactions.push(
    { id: 'p1', type: 'PURCHASE', amount: 400n, allocationId: 'personal', intentId: 'intent', createdAt: at },
    { id: 'p2', type: 'PURCHASE', amount: 600n, allocationId: 'welfare', intentId: 'intent', createdAt: at },
  );
  state.bookings.set('b1', {
    id: 'b1',
    referenceNo: 'REF1',
    provider: 'hy',
    providerReserveId: '777',
    status: 'CONFIRMED',
    employeeId: 'emp',
    intentId: 'intent',
    transactionId: null,
    allocationId: null,
    hotelName: 'هتل نمونه',
    roomType: 'دوتخته',
    checkin: new Date('2026-12-20'),
    nights: 2,
    amount: 1000n,
    payable: 900n,
    refundedAmount: null,
    refundReviewRequired: false,
    canceledAt: null,
    settledAt: null,
    statusNote: null,
    ...booking,
  });
}

function setup(report: GdsReserveReport | null | (() => never), booking?: Partial<Row>) {
  const db = createDb();
  seed(db, booking);
  const upg = Object.create(UpgService.prototype);
  upg.prisma = db;
  const webhook = new TourismWebhookService(db, upg);
  const gds: any = {
    current: report,
    report: async () =>
      typeof gds.current === 'function' ? gds.current() : gds.current,
  };
  const sync = new HotelyarStatusSync(db, gds, webhook);
  const recovery = new HotelyarRecoveryService(db, sync, webhook);
  const service = new HotelRefundService(db, recovery, sync, webhook);
  return { db, gds, webhook, sync, service, recovery, cancels: new HotelCancelService(db, webhook) };
}

const ADMIN = { sub: 'admin-1', username: 'qa-admin' };

function refunds(db: any): [string, bigint][] {
  return db.state.transactions
    .filter((t: Row) => t.type === 'REFUND')
    .map((t: Row) => [t.allocationId, t.amount]);
}

async function conflictOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ConflictException, String(error));
    return error.getResponse() as { message: string; preview: any };
  }
  assert.fail('expected 409');
}

// ─── منطق خالص UPG ──────────────────────────────────────────────────────────

test('planRefund: cash first, then welfare newest-first, capped by net and spent', () => {
  const sources = refundSources([
    { allocationId: 'w1', type: 'PURCHASE', amount: 300n, personal: false },
    { allocationId: 'cash', type: 'PURCHASE', amount: 200n, personal: true },
    { allocationId: 'w2', type: 'PURCHASE', amount: 500n, personal: false },
    { allocationId: 'w2', type: 'REFUND', amount: 100n, personal: false },
  ]);
  const spent = new Map([['w1', 300n], ['cash', 200n], ['w2', 400n]]);
  assert.deepEqual(
    planRefund(sources, 700n, (id) => spent.get(id)!),
    [
      { allocationId: 'cash', amount: 200n },
      { allocationId: 'w2', amount: 400n },
      { allocationId: 'w1', amount: 100n },
    ],
  );
  // بیش از مانده → سقف مانده؛ spent کمتر → سقف spent
  spent.set('w1', 50n);
  const all = planRefund(sources, 'all', (id) => spent.get(id)!);
  assert.equal(all.reduce((s, p) => s + p.amount, 0n), 650n);
});

// ─── پیش‌نمایش ──────────────────────────────────────────────────────────────

test('preview: penalty 300 → 700 split cash 400 + tourism 300, read-only', async () => {
  const { db, service } = setup(
    cancelReport({ totalReturnToCustomer: 700, totalCustomerPenalty: 300 }),
  );
  const before = JSON.stringify([...db.state.bookings.values()], (_k, v) =>
    typeof v === 'bigint' ? v.toString() : v,
  );
  const p = await service.preview('REF1');
  assert.equal(p.allowed, true, p.blockReason ?? '');
  assert.equal(p.mode, 'cancel');
  assert.equal(p.unit, 'ریال');
  assert.equal(p.provider.result, 'ok');
  assert.equal(p.provider.decision, 'refund');
  assert.equal(p.provider.refund, '700');
  assert.equal(p.provider.penalty, '300');
  assert.equal(p.provider.deduction, '300');
  assert.deepEqual(
    p.sources.map((s) => [s.kind, s.wallet, s.paid, s.refunded, s.remaining, s.planned]),
    [
      ['cash', 'کارت بانکی', '400', '0', '400', '400'],
      ['welfare', 'گردشگری', '600', '0', '600', '300'],
    ],
  );
  assert.deepEqual(p.totals, { paid: '1000', refunded: '0', remaining: '1000', planned: '700' });
  assert.match(p.fingerprint, /^[0-9a-f]{64}$/);
  // هیچ نوشتنی
  assert.equal(refunds(db).length, 0);
  assert.equal(db.state.actions.size, 0);
  assert.equal(
    JSON.stringify([...db.state.bookings.values()], (_k, v) =>
      typeof v === 'bigint' ? v.toString() : v,
    ),
    before,
  );
  // بدون اطلاعات شخصی مسافر
  assert.ok(!JSON.stringify(p).includes('guest'));
  // جست‌وجو با شناسهٔ هتل‌یار هم کار می‌کند
  assert.equal((await service.preview('777')).booking.referenceNo, 'REF1');
});

test('preview & execute: Hotelyar status -1 (rejected booking) with empty changesLog refunds full amount', async () => {
  for (const status of [-1, '-1'] as const) {
    const { db, service } = setup(
      { reservationId: 777, externalId: 'REF1', status, changesLog: [] },
      { status: 'PENDING' },
    );
    const p = await service.preview('REF1');
    assert.equal(p.allowed, true, p.blockReason ?? '');
    assert.equal(p.mode, 'cancel');
    assert.equal(p.provider.result, 'ok');
    assert.equal(p.provider.status, '-1');
    assert.equal(p.provider.decision, 'refund');
    assert.equal(p.provider.refund, '1000');
    assert.equal(p.provider.deduction, '0');
    assert.equal(p.provider.reason, 'درخواست رزرو از سمت هتل‌یار رد شد');
    assert.equal(p.totals.planned, '1000');

    const result = await service.execute('REF1', p.fingerprint, ADMIN);
    assert.equal(result.outcome, 'applied');
    assert.equal(result.refunded, '1000');
    assert.deepEqual(refunds(db), [['personal', 400n], ['welfare', 600n]]);
    const booking = db.state.bookings.get('b1');
    assert.equal(booking.status, 'CANCELED');
    assert.equal(booking.refundedAmount, 1000n);
    assert.equal(booking.payable, 0n);
    assert.equal(booking.statusNote, 'درخواست رزرو از سمت هتل‌یار رد شد');
    await conflictOf(service.execute('REF1', p.fingerprint, ADMIN));
  }
});

test('preview & execute: Hotelyar status 1 + totalNights 0 with changesLog refunds exact amount', async () => {
  for (const [status, totalNights] of [
    [1, 0],
    ['1', '0'],
  ] as const) {
    const { db, service } = setup(
      cancelReport(
        { totalReturnToCustomer: 700, totalCustomerPenalty: 300 },
        { status, totalNights },
      ),
      { status: 'CONFIRMED' },
    );
    const p = await service.preview('REF1');
    assert.equal(p.allowed, true, p.blockReason ?? '');
    assert.equal(p.mode, 'cancel');
    assert.equal(p.provider.status, '1');
    assert.equal(p.provider.decision, 'refund');
    assert.equal(p.provider.refund, '700');
    assert.equal(p.totals.planned, '700');

    const result = await service.execute('REF1', p.fingerprint, ADMIN);
    assert.equal(result.outcome, 'applied');
    assert.equal(result.refunded, '700');
    assert.deepEqual(refunds(db), [['personal', 400n], ['welfare', 300n]]);
  }
});

// ─── اجرا ───────────────────────────────────────────────────────────────────

test('execute: refunds exactly the previewed split once and records the action', async () => {
  const { db, service } = setup(
    cancelReport({ totalReturnToCustomer: 700, totalCustomerPenalty: 300 }),
  );
  const p = await service.preview('REF1');
  const result = await service.execute('REF1', p.fingerprint, ADMIN);
  assert.equal(result.outcome, 'applied');
  assert.equal(result.refunded, '700');
  assert.deepEqual(refunds(db), [['personal', 400n], ['welfare', 300n]]);
  const booking = db.state.bookings.get('b1');
  assert.equal(booking.status, 'CANCELED');
  assert.equal(booking.refundedAmount, 700n);
  assert.equal(booking.payable, 300n);
  assert.equal(db.state.intents.get('intent').refundedAmount, 700n);
  assert.equal(db.state.allocations.get('personal').spent, 0n);
  assert.equal(db.state.allocations.get('welfare').spent, 300n);
  // نتیجه تازه‌سازی‌شده + سابقه
  assert.equal(result.preview.allowed, false);
  assert.match(result.preview.blockReason!, /قبلاً تعیین تکلیف/);
  assert.equal(result.preview.actions[0].result, 'APPLIED');
  assert.equal(result.preview.actions[0].admin, 'qa-admin');
  assert.equal(result.preview.actions[0].refunded, '700');

  // تکرار با همان تأیید → 409، هیچ پول اضافه
  const again = await conflictOf(service.execute('REF1', p.fingerprint, ADMIN));
  assert.equal(again.preview.allowed, false);
  assert.equal(refunds(db).length, 2);
});

test('execute: stale fingerprint stops with a fresh preview and moves no money', async () => {
  const { db, gds, service } = setup(
    cancelReport({ totalReturnToCustomer: 700, totalCustomerPenalty: 300 }),
  );
  const p = await service.preview('REF1');
  gds.current = cancelReport({ totalReturnToCustomer: 600, totalCustomerPenalty: 400 });
  const body = await conflictOf(service.execute('REF1', p.fingerprint, ADMIN));
  assert.match(body.message, /تغییر کرده/);
  assert.equal(body.preview.provider.refund, '600');
  assert.notEqual(body.preview.fingerprint, p.fingerprint);
  assert.equal(refunds(db).length, 0);
  assert.equal(db.state.bookings.get('b1').status, 'CONFIRMED');
  assert.equal(db.state.actions.size, 0);
  // با پیش‌نمایش تازه اجرا می‌شود
  const ok = await service.execute('REF1', body.preview.fingerprint, ADMIN);
  assert.equal(ok.refunded, '600');
});

test('execute: double click / concurrent requests refund only once', async () => {
  const { db, service } = setup(cancelReport({ totalCustomerPenalty: 0 }));
  const p = await service.preview('REF1');
  const results = await Promise.allSettled([
    service.execute('REF1', p.fingerprint, ADMIN),
    service.execute('REF1', p.fingerprint, ADMIN),
    service.execute('REF1', p.fingerprint, ADMIN),
  ]);
  const applied = results.filter(
    (r) => r.status === 'fulfilled' && 'outcome' in r.value && r.value.outcome === 'applied',
  );
  assert.equal(applied.length, 1);
  for (const r of results) {
    if (r.status === 'rejected') assert.ok(r.reason instanceof ConflictException);
  }
  assert.equal(refunds(db).reduce((s, [, a]) => s + a, 0n), 1000n);
  assert.equal(db.state.actions.size, 1);
});

test('execute: webhook landing first or mid-flight never double-credits', async () => {
  // webhook قبل از اجرا → اثر انگشت عوض شده → 409
  {
    const report = cancelReport({ totalReturnToCustomer: 700, totalCustomerPenalty: 300 });
    const { db, webhook, service } = setup(report);
    const p = await service.preview('REF1');
    await webhook.handle({ action: 'change', detail: { reservationId: 777, changeId: 9, report } } as any);
    await conflictOf(service.execute('REF1', p.fingerprint, ADMIN));
    assert.equal(refunds(db).reduce((s, [, a]) => s + a, 0n), 700n);
  }
  // webhook بعد از تطبیق و ثبت اقدام، پیش از ادعای رزرو → DUPLICATE
  {
    const report = cancelReport({ totalReturnToCustomer: 700, totalCustomerPenalty: 300 });
    const { db, webhook, service } = setup(report);
    const p = await service.preview('REF1');
    const create = db.hotelRefundAction.create;
    db.hotelRefundAction.create = async (args: any) => {
      await webhook.handle({ action: 'change', detail: { reservationId: 777, changeId: 9, report } } as any);
      return create(args);
    };
    const result = await service.execute('REF1', p.fingerprint, ADMIN);
    assert.equal(result.outcome, 'duplicate');
    assert.equal(refunds(db).reduce((s, [, a]) => s + a, 0n), 700n);
    assert.equal([...db.state.actions.values()][0].result, 'DUPLICATE');
  }
});

test('execute: amount drift inside the transaction rolls everything back; FAILED can be retried', async () => {
  const { db, webhook, service } = setup(cancelReport({ totalReturnToCustomer: 700 }));
  // مستقیم: مبلغ واقعی ≠ تأییدشده → Conflict و هیچ اثری
  const booking = { ...db.state.bookings.get('b1') };
  await assert.rejects(
    webhook.applyProviderCancel(
      booking,
      { kind: 'refund', refund: 700n, reason: 'x' },
      'test',
      { reservationId: '777', report: cancelReport({ totalReturnToCustomer: 700 }) },
      'CANCELED',
      500n,
    ),
    ConflictException,
  );
  assert.equal(refunds(db).length, 0);
  assert.equal(db.state.bookings.get('b1').refundedAmount, null);
  assert.equal(db.state.bookings.get('b1').status, 'CONFIRMED');

  // از پنل: خطای اجرا → FAILED ثبت، پول دست‌نخورده، تکرار همان تأیید مجاز
  const p = await service.preview('REF1');
  const original = webhook.applyProviderCancel.bind(webhook);
  webhook.applyProviderCancel = async () => {
    throw new Error('db down');
  };
  const failed = await service.execute('REF1', p.fingerprint, ADMIN);
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.preview.actions[0].result, 'FAILED');
  assert.equal(refunds(db).length, 0);
  webhook.applyProviderCancel = original;
  const ok = await service.execute('REF1', p.fingerprint, ADMIN);
  assert.equal(ok.outcome, 'applied');
  assert.equal(db.state.actions.size, 1);
});

test('resolve mode: canceled + review-required booking is settled with the definitive amount', async () => {
  const { db, service } = setup(cancelReport({ totalReturnToCustomer: 1000 }), {
    status: 'CANCELED',
    refundReviewRequired: true,
  });
  const p = await service.preview('REF1');
  assert.equal(p.mode, 'resolve');
  assert.equal(p.allowed, true);
  const result = await service.execute('REF1', p.fingerprint, ADMIN);
  assert.equal(result.outcome, 'applied');
  assert.equal(result.refunded, '1000');
  const booking = db.state.bookings.get('b1');
  assert.equal(booking.refundReviewRequired, false);
  assert.equal(booking.refundedAmount, 1000n);
  assert.deepEqual(refunds(db), [['personal', 400n], ['welfare', 600n]]);
});

// ─── موارد مسدود (هیچ اعتباردهی) ────────────────────────────────────────────

test('blocked: uncertain, mismatched, errored or inconsistent cases never credit', async () => {
  const cases: [string, GdsReserveReport | null | (() => never), Partial<Row>, RegExp, (db: any) => void][] = [
    ['review (no amount)', cancelReport({}), {}, /قطعی نیست/, () => undefined],
    ['penalty only', cancelReport({ totalCustomerPenalty: 200 }), {}, /قطعی نیست/, () => undefined],
    ['partial cancel', { ...cancelReport({ totalReturnToCustomer: 500 }), changesLog: [{ changeId: 1, detail: { price: { totalReturnToCustomer: 500 }, changes: [{ operation: 1 }, { operation: 2 }] } }] }, {}, /قطعی نیست/, () => undefined],
    ['not canceled', { reservationId: 777, externalId: 'REF1', status: 'Booked' }, {}, /اعلام نکرده/, () => undefined],
    ['pending status 0', { reservationId: 777, externalId: 'REF1', status: 0, totalNights: '', changesLog: [] }, { status: 'PENDING' }, /اعلام نکرده/, () => undefined],
    ['confirmed status 1 empty nights', { reservationId: 777, externalId: 'REF1', status: 1, totalNights: '', changesLog: [] }, {}, /اعلام نکرده/, () => undefined],
    ['confirmed status 1', { reservationId: 777, externalId: 'REF1', status: 1, totalNights: 2, changesLog: [] }, {}, /اعلام نکرده/, () => undefined],
    ['confirmed full cancel without amount', { reservationId: 777, externalId: 'REF1', status: 1, totalNights: 0, changesLog: [] }, {}, /قطعی نیست/, () => undefined],
    ['confirmed partial cancel (totalNights > 0)', cancelReport({ totalReturnToCustomer: 500 }, { status: 1, totalNights: 2 }), {}, /قطعی نیست/, () => undefined],
    ['not found', null, {}, /برنگرداند/, () => undefined],
    ['identity mismatch', cancelReport({ totalReturnToCustomer: 700 }, { reservationId: 778 }), {}, /مغایرت/, () => undefined],
    ['externalId mismatch', cancelReport({ totalReturnToCustomer: 700 }, { externalId: 'OTHER' }), {}, /مغایرت/, () => undefined],
    ['provider error', () => { throw new Error('timeout'); }, {}, /خطا/, () => undefined],
    ['settled', cancelReport({ totalReturnToCustomer: 700 }), { settledAt: new Date() }, /تسویه/, () => undefined],
    ['already resolved', cancelReport({ totalReturnToCustomer: 700 }), { status: 'CANCELED', refundedAmount: 0n }, /قبلاً تعیین تکلیف/, () => undefined],
    ['canceled without review', cancelReport({ totalReturnToCustomer: 700 }), { status: 'CANCELED' }, /قابل استرداد نیست/, () => undefined],
    ['awaiting payment', cancelReport({ totalReturnToCustomer: 700 }), { status: 'AWAITING_PAYMENT' }, /قابل استرداد نیست/, () => undefined],
    ['legacy booking', cancelReport({ totalReturnToCustomer: 700 }), { intentId: null }, /پیش از UPG/, () => undefined],
    ['not hotelyar', cancelReport({ totalReturnToCustomer: 700 }), { provider: 'eg' }, /فقط رزروهای هتل‌یار/, () => undefined],
    ['no provider id', cancelReport({ totalReturnToCustomer: 700 }), { providerReserveId: null }, /شناسهٔ هتل‌یار ندارد/, () => undefined],
    ['intent incomplete', cancelReport({ totalReturnToCustomer: 700 }), {}, /کامل نشده/, (db) => (db.state.intents.get('intent').status = 'PROCESSING')],
    ['prior intent refund', cancelReport({ totalReturnToCustomer: 700 }), {}, /مغایرت/, (db) => (db.state.intents.get('intent').refundedAmount = 100n)],
    ['sources short', cancelReport({ totalReturnToCustomer: 1000 }), {}, /نمی‌خواند/, (db) => (db.state.allocations.get('welfare').spent = 100n)],
  ];
  for (const [name, report, booking, reason, mutate] of cases) {
    const { db, service } = setup(report, booking);
    mutate(db);
    const p = await service.preview(booking.providerReserveId === null ? 'REF1' : 'REF1');
    assert.equal(p.allowed, false, name);
    assert.equal(p.mode, null, name);
    assert.match(p.blockReason ?? '', reason, `${name}: ${p.blockReason}`);
    const body = await conflictOf(service.execute('REF1', p.fingerprint, ADMIN));
    assert.equal(body.preview.allowed, false, name);
    assert.equal(refunds(db).length, 0, name);
    assert.equal(db.state.actions.size, 0, name);
  }
});

test('blocked: another action still running', async () => {
  const { db, service } = setup(cancelReport({ totalReturnToCustomer: 700 }));
  db.state.actions.set('x', {
    id: 'x', bookingId: 'b1', fingerprint: 'f'.repeat(64), adminUsername: 'other',
    mode: 'cancel', result: 'STARTED', plannedRefund: 700n, refunded: null,
    error: null, createdAt: new Date(), finishedAt: null,
  });
  const p = await service.preview('REF1');
  assert.match(p.blockReason ?? '', /در حال اجراست/);
});

// ─── دسترسی سرور ────────────────────────────────────────────────────────────

async function guardAllows(
  method: 'GET' | 'POST',
  handler: keyof HotelRefundController,
  admin: { role: string; permissions: string[] },
): Promise<boolean> {
  const jwt: any = { verifyAsync: async () => ({ sub: 'a', username: 'u', role: 'admin' }) };
  const prisma: any = { admin: { findUnique: async () => ({ isActive: true, ...admin }) } };
  const guard = new AdminJwtGuard(jwt, new Reflector(), prisma);
  const request = { method, headers: { authorization: 'Bearer t' } };
  const context: any = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => HotelRefundController.prototype[handler],
    getClass: () => HotelRefundController,
  };
  try {
    return await guard.canActivate(context);
  } catch {
    return false;
  }
}

test('server access: preview is read-only for viewers; execute needs upg-review:write + write role', async () => {
  const viewerBookings = { role: 'VIEWER', permissions: ['bookings:read'] };
  const adminBookingsOnly = { role: 'ADMIN', permissions: ['bookings:read'] };
  const adminReview = { role: 'ADMIN', permissions: ['upg-review:write'] };
  const viewerReview = { role: 'VIEWER', permissions: ['upg-review:write'] };
  const superAdmin = { role: 'SUPER_ADMIN', permissions: [] };
  const nobody = { role: 'ADMIN', permissions: [] };

  assert.equal(await guardAllows('GET', 'preview', viewerBookings), true);
  assert.equal(await guardAllows('GET', 'preview', nobody), false);
  assert.equal(await guardAllows('POST', 'refund', viewerBookings), false);
  assert.equal(await guardAllows('POST', 'refund', adminBookingsOnly), false);
  assert.equal(await guardAllows('POST', 'refund', viewerReview), false);
  assert.equal(await guardAllows('POST', 'refund', adminReview), true);
  assert.equal(await guardAllows('POST', 'refund', superAdmin), true);
});

// ─── سناریوی ماک staging ────────────────────────────────────────────────────

test('GDS_MOCK_CANCEL scenarios', async () => {
  assert.deepEqual(mockCancelScenario('full'), { totalCustomerPenalty: 0 });
  assert.deepEqual(mockCancelScenario('review'), {});
  assert.deepEqual(mockCancelScenario('return:7000000'), { totalReturnToCustomer: 7000000 });
  assert.equal(mockCancelScenario(''), null);
  assert.equal(mockCancelScenario('nonsense'), null);
  assert.equal(mockCancelScenario(undefined), null);

  const prev = process.env.GDS_MOCK_CANCEL;
  process.env.GDS_MOCK_CANCEL = 'full';
  try {
    const client = new GdsMockClient();
    const rep = await client.report('777');
    assert.equal(rep?.status, 1);
    assert.equal(rep?.totalNights, 0);
    assert.equal(rep?.changesLog?.[0]?.detail?.changes?.[0]?.operation, 1);
  } finally {
    if (prev === undefined) delete process.env.GDS_MOCK_CANCEL;
    else process.env.GDS_MOCK_CANCEL = prev;
  }
});

function activeCancelRequest(db: ReturnType<typeof createDb>, override: Row = {}) {
  const request = {
    id: 'request-1',
    bookingId: 'b1',
    employeeId: 'emp',
    status: 'PENDING',
    refundAmount: null,
    decidedById: null,
    ...override,
  };
  db.state.cancelRequests.set(request.id, request);
  return request;
}

test('Hotelyar cancellation request: guarded panel approval is atomic and credits once', async () => {
  const { db, service, recovery } = setup(
    cancelReport({ totalReturnToCustomer: 700 }), { status: 'CANCEL_REQUESTED' },
  );
  const request = activeCancelRequest(db);
  const p = await service.preview('REF1');
  assert.equal(p.allowed, true, p.blockReason ?? '');
  await recovery.apply('REF1');
  assert.deepEqual(refunds(db), []);
  assert.equal(request.status, 'PENDING');

  const results = await Promise.allSettled([
    service.execute('REF1', p.fingerprint, ADMIN),
    service.execute('REF1', p.fingerprint, ADMIN),
    recovery.apply('REF1'),
  ]);
  assert.equal(results.filter((r) =>
    r.status === 'fulfilled' && 'outcome' in r.value && r.value.outcome === 'applied',
  ).length, 1);
  assert.deepEqual(refunds(db), [['personal', 400n], ['welfare', 300n]]);
  assert.equal(db.state.bookings.get('b1').status, 'CANCELED');
  assert.equal(request.status, 'APPROVED');
  assert.equal(request.decidedById, ADMIN.sub);
  assert.equal(request.refundAmount, 700n);
  await conflictOf(service.execute('REF1', p.fingerprint, ADMIN));
});

test('Hotelyar cancellation request: missing identity, amount or active matching request never credits', async () => {
  for (const [report, requestOverride] of [
    [cancelReport({ totalReturnToCustomer: 700 }, { reservationId: 888 }), {}],
    [cancelReport(), {}],
    [cancelReport({ totalReturnToCustomer: 700 }), { employeeId: 'someone-else' }],
    [cancelReport({ totalReturnToCustomer: 700 }), { status: 'REJECTED' }],
  ] as const) {
    const { db, service } = setup(report, { status: 'CANCEL_REQUESTED' });
    activeCancelRequest(db, requestOverride);
    const p = await service.preview('REF1');
    assert.equal(p.allowed, false);
    await conflictOf(service.execute('REF1', p.fingerprint, ADMIN));
    assert.deepEqual(refunds(db), []);
    assert.equal(db.state.actions.size, 0);
  }
});

test('Hotelyar cancellation request: manual APIs and a stale approval after rejection cannot refund', async () => {
  const { db, service, recovery, cancels } = setup(
    cancelReport({ totalReturnToCustomer: 700 }), { status: 'CANCEL_REQUESTED' },
  );
  const request = activeCancelRequest(db);
  const before = await service.preview('REF1');
  await assert.rejects(() => cancels.approve(request.id, ADMIN.sub, 1000, 'تأیید دستی'), ConflictException);
  await cancels.reject(request.id, ADMIN.sub, 'هتل کنسلی را نپذیرفت');
  await conflictOf(service.execute('REF1', before.fingerprint, ADMIN));
  assert.equal(request.status, 'REJECTED');
  assert.equal(db.state.bookings.get('b1').status, 'CONFIRMED');
  assert.deepEqual(refunds(db), []);

  const legacy = setup(cancelReport(), { status: 'CANCELED', refundReviewRequired: true });
  await assert.rejects(() => legacy.recovery.resolve('REF1', { refund: 1000, note: 'تأیید دستی' }), /پنل استعلام/);
  assert.deepEqual(refunds(legacy.db), []);
});

test('Hotelyar cancellation request: failure to close the request rolls back the wallet and booking', async () => {
  const { db, service } = setup(
    cancelReport({ totalReturnToCustomer: 700 }), { status: 'CANCEL_REQUESTED' },
  );
  activeCancelRequest(db);
  const close = db.hotelCancelRequest.updateMany;
  db.hotelCancelRequest.updateMany = async () => {
    throw new Error('simulated database failure while closing the request');
  };

  const p = await service.preview('REF1');
  const failed = await service.execute('REF1', p.fingerprint, ADMIN);
  assert.equal(failed.outcome, 'failed');
  assert.deepEqual(refunds(db), []);
  assert.equal(db.state.bookings.get('b1').status, 'CANCEL_REQUESTED');
  assert.equal(db.state.cancelRequests.get('request-1').status, 'PENDING');

  db.hotelCancelRequest.updateMany = close;
  const fresh = await service.preview('REF1');
  const result = await service.execute('REF1', fresh.fingerprint, ADMIN);
  assert.equal(result.outcome, 'applied');
  assert.deepEqual(refunds(db), [['personal', 400n], ['welfare', 300n]]);
});
