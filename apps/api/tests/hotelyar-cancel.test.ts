import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cancellationKind,
  decideCancellation,
} from '../src/app/tourism/providers/hotelyar/hotelyar-cancel';
import { GdsReserveReport } from '../src/app/tourism/providers/hotelyar/gds.types';
import { TourismWebhookService } from '../src/app/tourism/tourism-webhook.service';
import { HotelyarStatusSync } from '../src/app/tourism/hotelyar-status-sync.service';
import { UpgService } from '../src/app/upg/upg.service';

// ─── گزارش‌های نمونه ─────────────────────────────────────────────────────────

function cancelReport(
  price: Record<string, unknown> = {},
  ops = [1],
): GdsReserveReport {
  return {
    reservationId: 777,
    externalId: 'REF1',
    changesLog: [
      {
        changeId: 9,
        detail: { price, changes: ops.map((operation) => ({ operation })) },
      },
    ],
  };
}

test('decideCancellation: full refund only when amount is certain', () => {
  assert.deepEqual(decideCancellation(undefined, 1000n), { kind: 'none' });
  assert.deepEqual(
    decideCancellation({ reservationId: 1, status: 'Booked' }, 1000n),
    {
      kind: 'none',
    },
  );
  const full = decideCancellation(
    cancelReport({ totalReturnToCustomer: 1000 }),
    1000n,
  );
  assert.equal(full.kind, 'refund');
  assert.equal(full.kind === 'refund' && full.refund, 1000n);
  const penalty = decideCancellation(
    cancelReport({ totalReturnToCustomer: 700, totalCustomerPenalty: 300 }),
    1000n,
  );
  assert.equal(penalty.kind === 'refund' && penalty.refund, 700n);
  const zeroPenalty = decideCancellation(
    cancelReport({ totalCustomerPenalty: 0 }),
    1000n,
  );
  assert.equal(zeroPenalty.kind === 'refund' && zeroPenalty.refund, 1000n);
});

test('decideCancellation: unknown, oversized or partial → review, never credit', () => {
  assert.equal(decideCancellation(cancelReport({}), 1000n).kind, 'review');
  assert.equal(
    decideCancellation(cancelReport({ totalCustomerPenalty: 200 }), 1000n).kind,
    'review',
  );
  assert.equal(
    decideCancellation(cancelReport({ totalReturnToCustomer: 5000 }), 1000n)
      .kind,
    'review',
  );
  assert.equal(cancellationKind(cancelReport({}, [1, 2])), 'partial');
  assert.equal(
    decideCancellation(
      cancelReport({ totalReturnToCustomer: 500 }, [1, 2]),
      1000n,
    ).kind,
    'review',
  );
  // وضعیت متنی لغو بدون مبلغ
  assert.equal(
    decideCancellation({ reservationId: 1, status: 'Canceled' }, 1000n).kind,
    'review',
  );
  // کد عددی ناشناخته لغو حساب نمی‌شود
  assert.equal(
    decideCancellation({ reservationId: 1, status: 3 }, 1000n).kind,
    'none',
  );
});

// ─── DB حافظه‌ای با قفل سطری شبیه PostgreSQL ────────────────────────────────

type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (cond && typeof cond === 'object' && !(typeof cond === 'bigint')) {
      if ('notIn' in cond) return !cond.notIn.includes(row[key]);
      if ('in' in cond) return cond.in.includes(row[key]);
      if ('not' in cond) return row[key] !== cond.not;
      if ('gte' in cond) return row[key] >= cond.gte;
    }
    return row[key] === cond;
  });
}

function createDb() {
  const bookings = new Map<string, Row>();
  const events = new Map<string, Row>();
  const allocations = new Map<string, Row>();
  const transactions: Row[] = [];
  const intents = new Map<string, Row>();
  let lock: Promise<void> = Promise.resolve();
  let seq = 0;

  const db: any = {
    bookings,
    events,
    allocations,
    transactions,
    intents,
    hotelBooking: {
      findFirst: async ({ where }: any) =>
        [...bookings.values()].find((b) => matches(b, where)) ?? null,
      findUnique: async ({ where }: any) =>
        [...bookings.values()].find((b) => matches(b, where)) ?? null,
      findUniqueOrThrow: async ({ where }: any) => {
        const row = [...bookings.values()].find((b) => matches(b, where));
        if (!row) throw new Error('not found');
        return { ...row };
      },
      findMany: async ({ where }: any) =>
        [...bookings.values()]
          .filter((b) => matches(b, where))
          .map((b) => ({ ...b })),
      update: async ({ where, data }: any) => {
        const row = bookings.get(where.id)!;
        Object.assign(row, data);
        return { ...row };
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of bookings.values()) {
          if (matches(row, where)) {
            Object.assign(row, data);
            count++;
          }
        }
        return { count };
      },
    },
    gdsWebhookEvent: {
      findUnique: async ({ where }: any) => {
        const k = where.action_reservationId_changeId;
        return (
          events.get(`${k.action}|${k.reservationId}|${k.changeId}`) ?? null
        );
      },
      create: async ({ data }: any) => {
        const row = {
          id: `e${++seq}`,
          processedAt: null,
          error: null,
          ...data,
        };
        events.set(
          `${data.action}|${data.reservationId}|${data.changeId}`,
          row,
        );
        return row;
      },
      upsert: async ({ where, create }: any) => {
        const k = where.action_reservationId_changeId;
        const key = `${k.action}|${k.reservationId}|${k.changeId}`;
        if (!events.has(key))
          events.set(key, { id: `e${++seq}`, processedAt: null, ...create });
        return events.get(key);
      },
      update: async ({ where, data }: any) => {
        const row = [...events.values()].find((e) => e.id === where.id)!;
        Object.assign(row, data);
        return row;
      },
    },
    transaction: {
      findMany: async ({ where }: any) =>
        transactions
          .filter(
            (t) =>
              t.intentId === where.intentId && where.type.in.includes(t.type),
          )
          .map((t) => ({ ...t, allocation: allocations.get(t.allocationId) })),
      create: async ({ data }: any) => {
        const row = { id: `t${++seq}`, createdAt: new Date(), ...data };
        transactions.push(row);
        return row;
      },
    },
    walletAllocation: {
      findUniqueOrThrow: async ({ where }: any) => ({
        ...allocations.get(where.id),
      }),
      update: async ({ where, data }: any) => {
        const row = allocations.get(where.id)!;
        if (data.spent?.decrement !== undefined)
          row.spent -= data.spent.decrement;
        else if (data.spent !== undefined) row.spent = data.spent;
        return row;
      },
    },
    paymentIntent: {
      update: async ({ where, data }: any) => {
        const row = intents.get(where.id)!;
        row.refundedAmount += data.refundedAmount.increment;
        return row;
      },
    },
    // تراکنش‌ها سریالی اجرا می‌شوند، مثل قفل سطری روی یک رزرو
    $transaction: async (fn: (tx: any) => Promise<any>) => {
      const previous = lock;
      let release!: () => void;
      lock = new Promise((resolve) => (release = resolve));
      await previous;
      try {
        return await fn(db);
      } finally {
        release();
      }
    },
  };
  return db;
}

/** رزرو ترکیبی: ۶۰۰ از کیف گردشگری + ۴۰۰ از کارت (کیف شخصی) */
function seedMixed(db: any, status = 'PENDING') {
  db.allocations.set('welfare', {
    id: 'welfare',
    employeeId: 'emp',
    spent: 600n,
    definition: { name: 'گردشگری', kind: 'WELFARE' },
  });
  db.allocations.set('personal', {
    id: 'personal',
    employeeId: 'emp',
    spent: 400n,
    definition: { name: 'کارت بانکی', kind: 'PERSONAL' },
  });
  db.intents.set('intent', { id: 'intent', refundedAmount: 0n });
  const at = new Date('2026-12-13T10:00:00Z');
  db.transactions.push(
    {
      id: 'p1',
      type: 'PURCHASE',
      amount: 400n,
      allocationId: 'personal',
      intentId: 'intent',
      createdAt: at,
    },
    {
      id: 'p2',
      type: 'PURCHASE',
      amount: 600n,
      allocationId: 'welfare',
      intentId: 'intent',
      createdAt: at,
    },
  );
  db.bookings.set('b1', {
    id: 'b1',
    referenceNo: 'REF1',
    provider: 'hy',
    providerReserveId: '777',
    status,
    employeeId: 'emp',
    intentId: 'intent',
    transactionId: null,
    allocationId: null,
    hotelName: 'هتل نمونه',
    amount: 1000n,
    payable: 900n,
    refundedAmount: null,
    refundReviewRequired: false,
    canceledAt: null,
    statusNote: null,
    checkin: new Date('2026-12-20'),
    settledAt: null,
  });
}

function services(db: any, report: GdsReserveReport | null = null) {
  const upg = Object.create(UpgService.prototype);
  upg.prisma = db;
  const webhook = new TourismWebhookService(db, upg);
  const gds: any = { report: async () => report };
  const sync = new HotelyarStatusSync(db, gds, webhook);
  return { webhook, sync };
}

function refunds(db: any) {
  return db.transactions
    .filter((t: Row) => t.type === 'REFUND')
    .map((t: Row) => [t.allocationId, t.amount]);
}

test('webhook change-cancel on a PENDING mixed booking refunds each source exactly', async () => {
  const db = createDb();
  seedMixed(db);
  const { webhook } = services(db);
  const result = await webhook.handle({
    action: 'change',
    detail: {
      reservationId: 777,
      changeId: 9,
      report: cancelReport({ totalReturnToCustomer: 1000 }),
    },
  });
  assert.equal(result.status, 'processed');
  const booking = db.bookings.get('b1');
  assert.equal(booking.status, 'CANCELED');
  assert.equal(booking.refundedAmount, 1000n);
  assert.equal(booking.payable, 0n);
  assert.deepEqual(refunds(db), [
    ['personal', 400n],
    ['welfare', 600n],
  ]);
  assert.equal(db.allocations.get('welfare').spent, 0n);
  assert.equal(db.allocations.get('personal').spent, 0n);
  assert.equal(db.intents.get('intent').refundedAmount, 1000n);
});

test('duplicate and concurrent cancel events refund only once', async () => {
  const db = createDb();
  seedMixed(db, 'CONFIRMED');
  const { webhook, sync } = services(
    db,
    cancelReport({ totalReturnToCustomer: 1000 }),
  );
  const payload = {
    action: 'change',
    detail: {
      reservationId: 777,
      changeId: 9,
      report: cancelReport({ totalReturnToCustomer: 1000 }),
    },
  };
  const booking = { ...db.bookings.get('b1') };
  await Promise.all([
    webhook.handle(payload),
    webhook.handle({ ...payload, detail: { ...payload.detail, changeId: 10 } }),
    webhook.handle({
      action: 'reserve_reject',
      detail: { reservationId: 777 },
    }),
    sync.syncBooking(booking, true),
  ]);
  assert.equal(
    await webhook.handle(payload).then((r) => r.status),
    'duplicate',
  );
  const total = refunds(db).reduce(
    (sum: bigint, [, a]: [string, bigint]) => sum + a,
    0n,
  );
  assert.equal(total, 1000n);
  assert.equal(db.intents.get('intent').refundedAmount, 1000n);
});

test('cancel with penalty refunds only the returned amount, penalty stays payable', async () => {
  const db = createDb();
  seedMixed(db, 'CONFIRMED');
  const { webhook } = services(db);
  await webhook.handle({
    action: 'change',
    detail: {
      reservationId: 777,
      changeId: 9,
      report: cancelReport({
        totalReturnToCustomer: 700,
        totalCustomerPenalty: 300,
      }),
    },
  });
  const booking = db.bookings.get('b1');
  assert.equal(booking.refundedAmount, 700n);
  assert.equal(booking.payable, 300n);
  const total = refunds(db).reduce(
    (sum: bigint, [, a]: [string, bigint]) => sum + a,
    0n,
  );
  assert.equal(total, 700n);
});

test('unknown refund amount: shown canceled, no credit, flagged and resolvable once', async () => {
  const db = createDb();
  seedMixed(db);
  const { webhook } = services(db);
  await webhook.handle({
    action: 'change',
    detail: { reservationId: 777, changeId: 9, report: cancelReport({}) },
  });
  let booking = db.bookings.get('b1');
  assert.equal(booking.status, 'CANCELED');
  assert.equal(booking.refundReviewRequired, true);
  assert.equal(booking.refundedAmount, null);
  assert.deepEqual(refunds(db), []);

  await assert.rejects(webhook.resolveReview('b1', 5000n, 'بیش از مبلغ'));
  assert.equal(
    await webhook.resolveReview('b1', 1000n, 'تأیید از روی گزارش هتل‌یار'),
    1000n,
  );
  await assert.rejects(webhook.resolveReview('b1', 1000n, 'تکرار'));
  booking = db.bookings.get('b1');
  assert.equal(booking.refundReviewRequired, false);
  assert.equal(booking.refundedAmount, 1000n);
  assert.equal(db.intents.get('intent').refundedAmount, 1000n);
});

test('unknown webhook action is kept unprocessed and moves no money', async () => {
  const db = createDb();
  seedMixed(db);
  const { webhook } = services(db);
  const result = await webhook.handle({
    action: 'mystery',
    detail: { reservationId: 777 },
  });
  assert.equal(result.status, 'unhandled');
  const event = [...db.events.values()][0];
  assert.equal(event.processedAt, null);
  assert.match(event.error, /mystery/);
  assert.equal(db.bookings.get('b1').status, 'PENDING');
  assert.deepEqual(refunds(db), []);
});

test('explicit cancel action uses the report amount', async () => {
  const db = createDb();
  seedMixed(db);
  const { webhook } = services(db);
  await webhook.handle({
    action: 'reserve_cancel',
    detail: {
      reservationId: 777,
      report: cancelReport({ totalReturnToCustomer: 1000 }),
    },
  });
  assert.equal(db.bookings.get('b1').status, 'CANCELED');
  assert.equal(db.bookings.get('b1').refundedAmount, 1000n);
});

test('late confirm after cancel does not revert', async () => {
  const db = createDb();
  seedMixed(db);
  const { webhook } = services(db);
  await webhook.handle({
    action: 'reserve_reject',
    detail: { reservationId: 777 },
  });
  await webhook.handle({ action: 'reserve', detail: { reservationId: 777 } });
  assert.equal(db.bookings.get('b1').status, 'REJECTED');
});

test('sync: dry-run writes nothing; not-found and errors never credit', async () => {
  const db = createDb();
  seedMixed(db);
  const report = cancelReport({ totalReturnToCustomer: 1000 });
  const { sync } = services(db, report);
  const booking = { ...db.bookings.get('b1') };
  const dry = await sync.syncBooking(booking, false);
  assert.equal(dry.result, 'would-apply');
  assert.equal(dry.refund, '1000');
  assert.equal(db.bookings.get('b1').status, 'PENDING');
  assert.equal(db.events.size, 0);

  const missing = await services(db, null).sync.syncBooking(booking, true);
  assert.equal(missing.result, 'not-found');
  const failing = services(db).sync;
  (failing as any).gds = {
    report: async () => {
      throw new Error('down');
    },
  };
  assert.equal((await failing.syncBooking(booking, true)).result, 'error');
  assert.deepEqual(refunds(db), []);

  const applied = await sync.syncBooking(booking, true);
  assert.equal(applied.result, 'applied');
  assert.equal(db.bookings.get('b1').status, 'CANCELED');
  const again = await sync.syncBooking(booking, true);
  assert.equal(again.result, 'duplicate');
  assert.equal(refunds(db).length, 2);
});
