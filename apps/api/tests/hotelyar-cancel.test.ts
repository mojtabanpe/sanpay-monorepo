import 'reflect-metadata';
import { egPenalty } from '../src/app/tourism/eg-reservation';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cancellationKind,
  decideCancellation,
  statusSaysCanceled,
  statusSaysConfirmedFullCancel,
  statusSaysRejected,
} from '../src/app/tourism/providers/hotelyar/hotelyar-cancel';
import { GdsReserveReport } from '../src/app/tourism/providers/hotelyar/gds.types';
import { TourismWebhookService } from '../src/app/tourism/tourism-webhook.service';
import {
  HOTELYAR_SYNC_BATCH,
  hotelyarSyncMode,
  HotelyarStatusSync,
} from '../src/app/tourism/hotelyar-status-sync.service';
import { GdsHttpClient } from '../src/app/tourism/providers/hotelyar/gds-http.client';
import { UpgService } from '../src/app/upg/upg.service';
import {
  HotelCancelService,
  tehranToday,
  toCancelInfo,
} from '../src/app/tourism/hotel-cancel.service';
import { sanitizeEmployeeStatusNote } from '../src/app/tourism/providers/provider-id';
import { TourismService } from '../src/app/tourism/tourism.service';

// این فایل مسیر legacyِ هتل‌یار (کنسل/سینک) را تست می‌کند؛ آن مسیر فقط با
// فلگ برگشت‌پذیری فعال است، پس پیش‌فرض تست‌ها HOTELYAR_ENABLED=true است.
// comportamento پیش‌فرض غیرفعال در hotelyar-disabled.test.ts پوشش داده شده.
process.env.HOTELYAR_ENABLED = 'true';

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
  assert.equal(
    decideCancellation({ reservationId: 1, status: 0 }, 1000n).kind,
    'none',
  );
  assert.equal(
    decideCancellation({ reservationId: 1, status: 1 }, 1000n).kind,
    'none',
  );
  assert.equal(
    decideCancellation({ reservationId: 1, status: -2 }, 1000n).kind,
    'none',
  );
});

test('decideCancellation: status -1 (rejected booking) refunds full amount unless changesLog overrides or conflicts', () => {
  // تشخیص status -1 عددی و متنی
  assert.equal(statusSaysRejected({ reservationId: 1, status: -1 }), true);
  assert.equal(statusSaysRejected({ reservationId: 1, status: '-1' }), true);
  assert.equal(statusSaysRejected({ reservationId: 1, status: ' -1 ' }), true);
  assert.equal(statusSaysCanceled({ reservationId: 1, status: -1 }), true);
  assert.equal(statusSaysCanceled({ reservationId: 1, status: '-1' }), true);
  for (const status of [0, '0', 1, '1', 3, -2, '-2', undefined]) {
    assert.equal(statusSaysRejected({ reservationId: 1, status }), false);
    assert.equal(statusSaysCanceled({ reservationId: 1, status }), false);
  }

  // حالت عادی رد درخواست بوک: changesLog خالی یا غایب → کل مبلغ با پیام شفاف
  for (const report of [
    { reservationId: 1, status: -1 },
    { reservationId: 1, status: -1, changesLog: [] },
    { reservationId: 1, status: '-1', changesLog: [] },
    { reservationId: 1, status: ' -1 ' },
  ]) {
    assert.deepEqual(decideCancellation(report, 440_000_000n), {
      kind: 'refund',
      refund: 440_000_000n,
      reason: 'درخواست رزرو از سمت هتل رد شد',
    });
  }

  // اگر در changesLog مبلغ برگشتی صریح آمده باشد از همان منطق تطابق مبلغ استفاده می‌شود
  const withExplicitReturn = decideCancellation(
    {
      ...cancelReport({
        totalReturnToCustomer: 700,
        totalCustomerPenalty: 300,
      }),
      status: -1,
    },
    1000n,
  );
  assert.equal(withExplicitReturn.kind, 'refund');
  assert.equal(
    withExplicitReturn.kind === 'refund' && withExplicitReturn.refund,
    700n,
  );

  // مبلغ بیش از مبلغ رزرو یا منفی در changesLog → review (هرگز بیش‌پرداخت نمی‌شود)
  assert.equal(
    decideCancellation(
      { ...cancelReport({ totalReturnToCustomer: 5000 }), status: -1 },
      1000n,
    ).kind,
    'review',
  );
  assert.equal(
    decideCancellation(
      { ...cancelReport({ totalReturnToCustomer: -10 }), status: -1 },
      1000n,
    ).kind,
    'review',
  );

  // جریمهٔ غیرصفر صریح در changesLog بدون totalReturnToCustomer → review
  assert.equal(
    decideCancellation(
      { ...cancelReport({ totalCustomerPenalty: 200 }), status: -1 },
      1000n,
    ).kind,
    'review',
  );

  // لغو جزئی حتی با status: -1 → review
  assert.equal(
    decideCancellation(
      { ...cancelReport({ totalReturnToCustomer: 500 }, [1, 2]), status: -1 },
      1000n,
    ).kind,
    'review',
  );
});

test('employee-facing statusNote never exposes supplier or gateway names (including legacy DB notes)', () => {
  // خروجی‌های مستقیم decideCancellation نباید نام هیچ تأمین‌کننده‌ای داشته باشند
  const forbidden =
    /هتل‌?یار|اقامت\s*[۲2][۴4]|تومن|hotelyar|worldgds|eghamat|\bgrs\b|toman/i;
  for (const decision of [
    decideCancellation({ reservationId: 1, status: -1 }, 1000n),
    decideCancellation(cancelReport({ totalReturnToCustomer: 1000 }), 1000n),
    decideCancellation(
      cancelReport({ totalReturnToCustomer: 700, totalCustomerPenalty: 300 }),
      1000n,
    ),
    decideCancellation(cancelReport({}), 1000n),
    decideCancellation(cancelReport({ totalReturnToCustomer: 5000 }), 1000n),
    decideCancellation(
      cancelReport({ totalReturnToCustomer: 500 }, [1, 2]),
      1000n,
    ),
  ]) {
    if ('reason' in decision) {
      assert.equal(forbidden.test(decision.reason), false, decision.reason);
    }
  }

  // پاک‌سازی رکوردهای قبلی ذخیره‌شده در DB برای کارمند
  assert.equal(
    sanitizeEmployeeStatusNote('درخواست رزرو از سمت هتل‌یار رد شد'),
    'درخواست رزرو از سمت هتل رد شد',
  );
  assert.equal(
    sanitizeEmployeeStatusNote('رزرو از سمت هتلیار لغو شد'),
    'رزرو از سمت هتل لغو شد',
  );
  assert.equal(
    sanitizeEmployeeStatusNote('رزرو از سمت اقامت۲۴ لغو شد'),
    'رزرو از سمت هتل لغو شد',
  );
  assert.equal(
    sanitizeEmployeeStatusNote('رزرو از سمت اقامت 24 رد شد'),
    'رزرو از سمت هتل رد شد',
  );
  assert.equal(
    sanitizeEmployeeStatusNote(
      'خطای درگاه تومن / TomanPay / WorldGDS / GRS / Hotelyar',
    ),
    'خطای درگاه پرداخت / درگاه پرداخت / هتل / هتل / هتل',
  );
  // واحد پول «تومان» حفظ می‌شود
  assert.equal(
    sanitizeEmployeeStatusNote('مبلغ ۴۴,۰۰۰,۰۰۰ تومان برگشت داده شد'),
    'مبلغ ۴۴,۰۰۰,۰۰۰ تومان برگشت داده شد',
  );
  assert.equal(sanitizeEmployeeStatusNote(null), null);
  assert.equal(sanitizeEmployeeStatusNote(''), null);

  // خروجی BookingReceipt برای کارمند نه providerName می‌فرستد و نه نام تأمین‌کننده در statusNote
  const svc: any = Object.create(TourismService.prototype);
  const receipt = svc.receipt(
    {
      id: 'b1',
      referenceNo: '53386507',
      providerReserveId: '1015577',
      provider: 'hy',
      status: 'CANCELED',
      hotelName: 'هتل نمونه WorldGDS',
      roomType: 'دوتخته هتل‌یار',
      nights: 2,
      guestName: 'کارمند',
      amount: 440_000_000n,
      statusNote: 'درخواست رزرو از سمت هتل‌یار رد شد',
      refundedAmount: 440_000_000n,
      cancellationFee: null,
      holdExpiresAt: null,
      createdAt: new Date('2026-12-16T00:00:00Z'),
    },
    'گردشگری',
    0,
    '2026-12-20',
    '2026-12-22',
  );
  assert.equal(receipt.providerName, '');
  assert.equal(receipt.providerReserveId, '1015577');
  assert.equal(receipt.referenceNo, '53386507');
  assert.equal(receipt.statusNote, 'درخواست رزرو از سمت هتل رد شد');
  assert.equal(forbidden.test(JSON.stringify(receipt)), false);
});

test('decideCancellation: confirmed booking cancel requires status 1 + totalNights 0; remaining nights → partial review', () => {
  // تشخیص status 1 + totalNights 0 (عددی و رشته‌ای)
  assert.equal(
    statusSaysConfirmedFullCancel({
      reservationId: 1,
      status: 1,
      totalNights: 0,
    }),
    true,
  );
  assert.equal(
    statusSaysConfirmedFullCancel({
      reservationId: 1,
      status: '1',
      totalNights: '0',
    }),
    true,
  );
  assert.equal(
    statusSaysCanceled({ reservationId: 1, status: 1, totalNights: 0 }),
    true,
  );

  // رشتهٔ خالی یا نبودن totalNights هرگز صفر حساب نمی‌شود (از جمله در status: 0 مستند ۶.۳)
  for (const report of [
    { reservationId: 1, status: 0, totalNights: '' },
    { reservationId: 1, status: '0', totalNights: '' },
    { reservationId: 1, status: 0, totalNights: 0 },
    { reservationId: 1, status: 1, totalNights: '' },
    { reservationId: 1, status: 1, totalNights: '   ' },
    { reservationId: 1, status: 1 },
    { reservationId: 1, status: 1, totalNights: 2 },
  ]) {
    assert.equal(statusSaysConfirmedFullCancel(report), false);
    assert.deepEqual(decideCancellation(report, 1000n), { kind: 'none' });
  }

  // status: 1 + totalNights: 0 با changesLog معتبر → refund
  for (const [status, totalNights] of [
    [1, 0],
    ['1', '0'],
  ] as const) {
    const withPenalty = decideCancellation(
      {
        ...cancelReport({
          totalReturnToCustomer: 700,
          totalCustomerPenalty: 300,
        }),
        status,
        totalNights,
      },
      1000n,
    );
    assert.equal(withPenalty.kind, 'refund');
    assert.equal(withPenalty.kind === 'refund' && withPenalty.refund, 700n);

    const zeroPenalty = decideCancellation(
      {
        ...cancelReport({ totalCustomerPenalty: 0 }),
        status,
        totalNights,
      },
      1000n,
    );
    assert.equal(zeroPenalty.kind, 'refund');
    assert.equal(zeroPenalty.kind === 'refund' && zeroPenalty.refund, 1000n);
  }

  // status: 1 + totalNights: 0 بدون مبلغ در changesLog → review (هرگز مبلغ حدس زده نمی‌شود)
  for (const report of [
    { reservationId: 1, status: 1, totalNights: 0, changesLog: [] },
    { reservationId: 1, status: '1', totalNights: '0' },
    { ...cancelReport({}), status: 1, totalNights: 0 },
  ]) {
    assert.equal(decideCancellation(report, 1000n).kind, 'review');
  }

  // status: 1 + totalNights > 0 + عملیات کنسلی در changesLog → لغو جزئی → review
  for (const report of [
    {
      ...cancelReport({ totalReturnToCustomer: 500 }),
      status: 1,
      totalNights: 2,
    },
    {
      ...cancelReport({ totalReturnToCustomer: 1000 }),
      status: '1',
      totalNights: '1',
    },
    {
      reservationId: 1,
      status: 1,
      totalNights: 2,
      changesLog: [
        {
          changeId: 8,
          detail: {
            price: { totalReturnToCustomer: 500 },
            changes: [{ operation: 1 }],
          },
        },
        { changeId: 9, detail: { price: {}, changes: [{ operation: 2 }] } },
      ],
    },
  ]) {
    assert.equal(cancellationKind(report), 'partial');
    assert.equal(decideCancellation(report, 1000n).kind, 'review');
  }
});

// ─── DB حافظه‌ای با قفل سطری شبیه PostgreSQL ────────────────────────────────

type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return cond.some((branch: Row) => matches(row, branch));
    if (cond && typeof cond === 'object' && !(typeof cond === 'bigint')) {
      if ('notIn' in cond) return !cond.notIn.includes(row[key]);
      if ('in' in cond) return cond.in.includes(row[key]);
      if ('not' in cond) return row[key] !== cond.not;
      if ('gte' in cond) return row[key] >= cond.gte;
      if ('gt' in cond) return row[key] > cond.gt;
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
  const cancelRequests = new Map<string, Row>();
  let lock: Promise<void> = Promise.resolve();
  let seq = 0;

  const db: any = {
    bookings,
    events,
    allocations,
    transactions,
    intents,
    cancelRequests,
    hotelCancelRequest: {
      create: async ({ data }: any) => {
        const row = {
          id: `cr${++seq}`,
          status: 'PENDING',
          refundAmount: null,
          note: null,
          decidedById: null,
          decidedAt: null,
          createdAt: new Date(),
          ...data,
        };
        cancelRequests.set(row.id, row);
        return { ...row };
      },
      findUnique: async ({ where, include }: any) => {
        const row = cancelRequests.get(where.id);
        return row
          ? {
              ...row,
              ...(include?.booking && {
                booking: { provider: bookings.get(row.bookingId)?.provider },
              }),
            }
          : null;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of cancelRequests.values()) {
          if (matches(row, where)) {
            Object.assign(row, data);
            count++;
          }
        }
        return { count };
      },
    },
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
      findMany: async ({ where, orderBy, take }: any) => {
        let rows = [...bookings.values()].filter((b) => matches(b, where));
        if (orderBy) {
          const [[key, dir]] = Object.entries(orderBy) as [string, string][];
          rows.sort(
            (a, b) =>
              (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) *
              (dir === 'desc' ? -1 : 1),
          );
        }
        if (take !== undefined) rows = rows.slice(0, take);
        return rows.map((b) => ({ ...b }));
      },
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

test('unknown refund amount: shown canceled, flagged, and no manual refund allowed', async () => {
  const db = createDb();
  seedMixed(db);
  const { webhook } = services(db);
  await webhook.handle({
    action: 'change',
    detail: { reservationId: 777, changeId: 9, report: cancelReport({}) },
  });
  const booking = db.bookings.get('b1');
  assert.equal(booking.status, 'CANCELED');
  assert.equal(booking.refundReviewRequired, true);
  assert.equal(booking.refundedAmount, null);
  assert.deepEqual(refunds(db), []);

  await assert.rejects(
    webhook.resolveReview('b1', 1000n, 'تأیید دستی'),
    /پنل استعلام و استرداد/,
  );
  assert.equal(booking.refundedAmount, null);
  assert.equal(booking.refundReviewRequired, true);
  assert.deepEqual(refunds(db), []);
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

// ─── تطبیق قطعی شناسه ───────────────────────────────────────────────────────

test('http report: sends v6.3 reserveId/externalId payload and parses documented response', async () => {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const sampleV63Response = {
    reservationId: 11481,
    hotelId: 256,
    hotelName: 'Esteghlal 2',
    status: 0,
    currentReserve: {
      operation: 0,
      operationName: 'Current reserve',
      detail: {
        price: {
          totalCustomerPrice: 3000000,
          totalAgencyCommission: 300000,
          totalHotelPrice: 2700000,
        },
      },
    },
    changesLog: [
      {
        changeId: 20309,
        operationDate: '2020-09-07 12:11:17.786964',
        detail: {
          price: {
            totalCustomerPrice: 0,
            totalAgencyCommission: 0,
            totalHotelPrice: 0,
            totalCustomerPenalty: 487500,
            totalReturnToCustomer: 655000,
          },
          changes: [
            {
              passenger: 'test',
              operation: 1,
              operationName: 'کنسل',
            },
          ],
        },
      },
    ],
  };

  const client = (response: unknown) => {
    const c: any = Object.create(GdsHttpClient.prototype);
    c.lang = 2;
    c.call = async (method: string, body: Record<string, unknown>) => {
      calls.push({ method, body });
      return response;
    };
    return c as GdsHttpClient;
  };

  // استعلام با reserveId عددی (مستند v6.3 صفحه ۳۲ و Postman): reserveId عددی، بدون reservationId و lang
  const byReserveId = await client(sampleV63Response).report('11481');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'report');
  assert.deepEqual(calls[0].body, { reserveId: 11481, externalId: '' });
  assert.equal('reservationId' in calls[0].body, false);
  assert.equal('lang' in calls[0].body, false);
  assert.equal(byReserveId?.reservationId, 11481);
  assert.equal(byReserveId?.status, 0);
  assert.equal(
    byReserveId?.changesLog?.[0]?.detail?.price?.totalReturnToCustomer,
    655000,
  );

  // استعلام با externalId متنی: reserveId باید 0 و externalId مقدار متنی باشد
  const byExternal = await client({
    reservationId: 11481,
    externalId: 'EXT-53386507',
    status: 0,
  }).report('EXT-53386507');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, {
    reserveId: 0,
    externalId: 'EXT-53386507',
  });
  assert.equal(byExternal?.reservationId, 11481);

  // ورودی خالی: هیچ فراخوانی به سرور نمی‌فرستد
  assert.equal(await client(sampleV63Response).report('   '), null);
  assert.equal(calls.length, 2);

  // تست سطح HTTP (fetch) با envelope رسمی v6.3
  const origFetch = globalThis.fetch;
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    sent.push({
      url: String(url),
      body: JSON.parse(String(init?.body ?? '{}')),
    });
    return new Response(
      JSON.stringify({
        status: true,
        errorCode: 0,
        description: 'Success',
        response: { ...sampleV63Response, reservationId: 1014242 },
        datetime: '2023-04-18 15:26:05',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  try {
    const httpClient: any = Object.create(GdsHttpClient.prototype);
    httpClient.baseUrl = 'https://apidemo.worldgds.com';
    httpClient.apiKey = 'test-key';
    httpClient.lang = 2;
    httpClient.sessionId = 'sess-123';
    httpClient.sessionExpiresAt = Date.now() + 60_000;
    const wireResult = await (httpClient as GdsHttpClient).report('1014242');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'https://apidemo.worldgds.com/report');
    assert.deepEqual(sent[0].body, {
      reserveId: 1014242,
      externalId: '',
      sessionId: 'sess-123',
    });
    assert.equal(wireResult?.reservationId, 1014242);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('http report: only an exact reservationId match is accepted', async () => {
  const client = (response: unknown) => {
    const c: any = Object.create(GdsHttpClient.prototype);
    c.lang = 2;
    c.call = async () => response;
    return c as GdsHttpClient;
  };
  // تک‌نتیجه با شناسهٔ دیگر یا بدون شناسه — رد
  assert.equal(await client({ reservationId: 888 }).report('777'), null);
  assert.equal(await client({ status: 'Canceled' }).report('777'), null);
  assert.equal(await client([{ status: 'Canceled' }]).report('777'), null);
  assert.equal(await client([]).report('777'), null);
  assert.equal(await client(null).report('777'), null);
  // تطبیق دقیق (عدد یا رشته) — پذیرفته، حتی بین چند نتیجه
  assert.equal(
    (await client({ reservationId: 777 }).report('777'))?.reservationId,
    777,
  );
  const many = await client([
    { reservationId: 1 },
    { reservationId: '777', status: 'x' },
  ]).report('777');
  assert.equal(many?.status, 'x');
});

test('sync: a report for another or unknown reservation never moves money', async () => {
  for (const report of [
    { ...cancelReport({ totalReturnToCustomer: 1000 }), reservationId: 888 },
    {
      ...cancelReport({ totalReturnToCustomer: 1000 }),
      reservationId: undefined as any,
    },
    { ...cancelReport({ totalReturnToCustomer: 1000 }), externalId: 'OTHER' },
  ]) {
    const db = createDb();
    seedMixed(db);
    const { sync } = services(db, report);
    const booking = { ...db.bookings.get('b1') };
    const outcome = await sync.syncBooking(booking, true);
    assert.equal(outcome.result, 'mismatch');
    assert.equal(db.bookings.get('b1').status, 'PENDING');
    assert.equal(db.bookings.get('b1').refundedAmount, null);
    assert.equal(db.events.size, 0);
    assert.deepEqual(refunds(db), []);
  }
});

test('webhook: mismatched or id-less report is stored unprocessed, no effect', async () => {
  for (const report of [
    { ...cancelReport({ totalReturnToCustomer: 1000 }), reservationId: 888 },
    {
      ...cancelReport({ totalReturnToCustomer: 1000 }),
      reservationId: undefined as any,
    },
    { ...cancelReport({ totalReturnToCustomer: 1000 }), externalId: 'OTHER' },
  ]) {
    for (const action of ['change', 'reserve_cancel', 'reserve']) {
      const db = createDb();
      seedMixed(db);
      const { webhook } = services(db);
      const result = await webhook.handle({
        action,
        detail: { reservationId: 777, changeId: 9, report },
      });
      assert.equal(result.status, 'mismatch', action);
      const event = [...db.events.values()][0];
      assert.equal(event.processedAt, null);
      assert.match(event.error, /تطبیق/);
      const booking = db.bookings.get('b1');
      assert.equal(booking.status, 'PENDING');
      assert.equal(booking.payable, 900n);
      assert.deepEqual(refunds(db), []);
    }
  }
});

test('applyProviderCancel itself refuses without an exact identity', async () => {
  const db = createDb();
  seedMixed(db);
  const { webhook } = services(db);
  const booking = { ...db.bookings.get('b1') };
  const decision = { kind: 'refund' as const, refund: 1000n, reason: 't' };
  await assert.rejects(
    webhook.applyProviderCancel(booking, decision, 'test', {
      reservationId: '888',
    }),
  );
  await assert.rejects(
    webhook.applyProviderCancel(booking, decision, 'test', {
      reservationId: '777',
      report: { reservationId: 888 },
    }),
  );
  // رزرو بدون شناسهٔ هتل‌یار فقط با externalId گزارش
  db.bookings.get('b1').providerReserveId = null;
  const legacy = { ...db.bookings.get('b1') };
  await assert.rejects(
    webhook.applyProviderCancel(legacy, decision, 'test', {
      reservationId: '777',
    }),
  );
  assert.deepEqual(refunds(db), []);
  assert.equal(
    await webhook.applyProviderCancel(legacy, decision, 'test', {
      reservationId: '777',
      report: { reservationId: 777, externalId: 'REF1' },
    }),
    true,
  );
  assert.equal(db.intents.get('intent').refundedAmount, 1000n);
});

// ─── گردش دسته‌ها ───────────────────────────────────────────────────────────

test('sync rotates through all open bookings without DB writes', async () => {
  const db = createDb();
  const total = HOTELYAR_SYNC_BATCH * 2 + 17;
  for (let i = 0; i < total; i++) {
    const id = `b${String(i).padStart(4, '0')}`;
    db.bookings.set(id, {
      id,
      referenceNo: `R${i}`,
      provider: 'hy',
      providerReserveId: String(1000 + i),
      status: i % 2 ? 'CONFIRMED' : 'PENDING',
      amount: 1000n,
      payable: 900n,
      refundedAmount: null,
      refundReviewRequired: false,
      checkin: new Date(Date.now() + 86_400_000),
      updatedAt: new Date('2026-01-01'), // همه یکسان: ترتیب updatedAt گیر می‌کرد
    });
  }
  const before = JSON.stringify([...db.bookings.values()], (_, v) =>
    typeof v === 'bigint' ? v.toString() : v,
  );
  const upg = Object.create(UpgService.prototype);
  upg.prisma = db;
  const gds: any = {
    report: async (id: string) => ({
      reservationId: Number(id),
      status: 'Booked',
    }),
  };
  const sync = new HotelyarStatusSync(
    db,
    gds,
    new TourismWebhookService(db, upg),
  );

  const seen = new Set<string>();
  const pages: number[] = [];
  for (let tick = 0; tick < 3; tick++) {
    const outcomes = await sync.syncOpen(false);
    pages.push(outcomes.length);
    for (const o of outcomes) {
      assert.equal(o.result, 'no-change');
      seen.add(o.referenceNo);
    }
  }
  assert.deepEqual(pages, [HOTELYAR_SYNC_BATCH, HOTELYAR_SYNC_BATCH, 17]);
  assert.equal(seen.size, total);
  // دور بعدی دوباره از ابتدا
  const again = await sync.syncOpen(false);
  assert.equal(again[0].referenceNo, 'R0');
  // dry-run و بدون تغییر: هیچ نوشتنی
  assert.equal(db.events.size, 0);
  assert.equal(
    JSON.stringify([...db.bookings.values()], (_, v) =>
      typeof v === 'bigint' ? v.toString() : v,
    ),
    before,
  );
});

test('sync rotation wraps when the list shrinks to an exact batch boundary', async () => {
  const db = createDb();
  for (let i = 0; i < HOTELYAR_SYNC_BATCH; i++) {
    const id = `b${String(i).padStart(4, '0')}`;
    db.bookings.set(id, {
      id,
      referenceNo: `R${i}`,
      provider: 'hy',
      providerReserveId: String(1000 + i),
      status: 'PENDING',
      amount: 1000n,
      refundedAmount: null,
      checkin: new Date(Date.now() + 86_400_000),
    });
  }
  const upg = Object.create(UpgService.prototype);
  upg.prisma = db;
  const gds: any = {
    report: async (id: string) => ({
      reservationId: Number(id),
      status: 'Booked',
    }),
  };
  const sync = new HotelyarStatusSync(
    db,
    gds,
    new TourismWebhookService(db, upg),
  );
  assert.equal((await sync.syncOpen(false)).length, HOTELYAR_SYNC_BATCH);
  // دستهٔ کامل بود؛ دورهٔ بعد خالی است و باید همان دوره از ابتدا شروع کند
  const next = await sync.syncOpen(false);
  assert.equal(next.length, HOTELYAR_SYNC_BATCH);
  assert.equal(next[0].referenceNo, 'R0');
});

// ─── درخواست کنسلی کارمند (بدون کنسلی خودکار نزد تأمین‌کننده) ─────────────

function cancelSetup(checkin = '2099-01-10') {
  const db = createDb();
  seedMixed(db, 'CONFIRMED');
  db.bookings.get('b1').createdAt = new Date(Date.now() - 900_000);
  db.bookings.get('b1').checkin = new Date(checkin);
  const { webhook } = services(db);
  const cancels = new HotelCancelService(db, webhook);
  return { db, webhook, cancels };
}

async function rejects(fn: () => Promise<unknown>, status: number) {
  await assert.rejects(fn, (e: any) => e.getStatus?.() === status);
}

test('hotel cancellation waits 15 minutes before any side effects', async (t) => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const provider of ['hy', 'eg']) {
    const { db, cancels } = cancelSetup();
    const booking = db.bookings.get('b1');
    booking.provider = provider;
    booking.createdAt = new Date(now - 899_999);
    await assert.rejects(() => cancels.request('emp', 'b1'), /۱۵ دقیقه/);
    assert.equal(booking.status, 'CONFIRMED');
    assert.equal(db.cancelRequests.size, 0);
    if (provider === 'hy') {
      booking.createdAt = new Date(now - 900_000);
      assert.equal((await cancels.request('emp', 'b1')).status, 'PENDING');
    }
  }
});

test('cancel request: only the owner, only CONFIRMED, never after checkin', async () => {
  const { db, cancels } = cancelSetup();
  await rejects(() => cancels.request('other', 'b1'), 404);

  db.bookings.get('b1').status = 'PENDING';
  await rejects(() => cancels.request('emp', 'b1'), 409);
  db.bookings.get('b1').status = 'CONFIRMED';

  const past = cancelSetup('2020-01-01');
  await rejects(() => past.cancels.request('emp', 'b1'), 409);
  assert.equal(past.db.bookings.get('b1').status, 'CONFIRMED');

  const info = await cancels.request('emp', 'b1');
  assert.equal(info.status, 'PENDING');
  assert.equal(db.bookings.get('b1').status, 'CANCEL_REQUESTED');
  assert.equal(db.cancelRequests.size, 1);
  // درخواست تکراری رد می‌شود و درخواست دوم ساخته نمی‌شود
  await rejects(() => cancels.request('emp', 'b1'), 409);
  assert.equal(db.cancelRequests.size, 1);
  // هیچ پولی جابه‌جا نشده
  assert.deepEqual(refunds(db), []);
});

test('tehranToday uses the Tehran calendar day', () => {
  // ۲۳:۰۰ UTC روز ۱۴ = ۰۲:۳۰ روز ۱۵ در تهران
  assert.equal(tehranToday(new Date('2026-12-14T23:00:00Z')), '2026-12-15');
});

test('approve: atomic partial refund, personal first, request APPROVED once', async () => {
  const { db, cancels } = cancelSetup();
  db.bookings.get('b1').provider = 'eg';
  const { id } = await cancels.request('emp', 'b1').then(() => ({
    id: [...db.cancelRequests.keys()][0],
  }));
  const [a, b] = await Promise.allSettled([
    cancels.approve(id, 'admin1', 700, 'تأیید اقامت۲۴'),
    cancels.approve(id, 'admin1', 700, 'تأیید اقامت۲۴'),
  ]);
  assert.equal(
    [a, b].filter((r) => r.status === 'fulfilled').length,
    1,
    'exactly one approve wins',
  );
  const booking = db.bookings.get('b1');
  assert.equal(booking.status, 'CANCELED');
  assert.equal(booking.refundedAmount, 700n);
  assert.equal(booking.payable, 300n);
  assert.deepEqual(refunds(db), [
    ['personal', 400n],
    ['welfare', 300n],
  ]);
  const req = db.cancelRequests.get(id);
  assert.equal(req.status, 'APPROVED');
  assert.equal(req.refundAmount, 700n);
  assert.equal(req.decidedById, 'admin1');
  await rejects(() => cancels.reject(id, 'admin1', 'دیر'), 409);
});

test('approve: refund above the booking amount is refused without side effects', async () => {
  const { db, cancels } = cancelSetup();
  db.bookings.get('b1').provider = 'eg';
  await cancels.request('emp', 'b1');
  const id = [...db.cancelRequests.keys()][0];
  await rejects(() => cancels.approve(id, 'admin1', 5000, 'زیاد'), 400);
  assert.equal(db.bookings.get('b1').status, 'CANCEL_REQUESTED');
  assert.equal(db.cancelRequests.get(id).status, 'PENDING');
  assert.deepEqual(refunds(db), []);
});

test('reject: booking back to CONFIRMED, request REJECTED, no money moves', async () => {
  const { db, cancels } = cancelSetup();
  await cancels.request('emp', 'b1');
  const id = [...db.cancelRequests.keys()][0];
  await cancels.reject(id, 'admin1', 'هتل نپذیرفت');
  assert.equal(db.bookings.get('b1').status, 'CONFIRMED');
  assert.equal(db.cancelRequests.get(id).status, 'REJECTED');
  assert.deepEqual(refunds(db), []);
  await rejects(() => cancels.approve(id, 'admin1', 1000, 'دیر'), 409);
  // بعد از رد، کارمند می‌تواند دوباره درخواست بدهد
  await cancels.request('emp', 'b1');
  assert.equal(db.cancelRequests.size, 2);
});

test('Hotelyar webhook and manual approve keep an active request pending until panel confirmation', async () => {
  const { db, webhook, cancels } = cancelSetup();
  await cancels.request('emp', 'b1');
  const id = [...db.cancelRequests.keys()][0];
  // تأیید تکراری رزرو، درخواست باز را پاک نمی‌کند
  await webhook.handle({ action: 'reserve', detail: { reservationId: 777 } });
  assert.equal(db.bookings.get('b1').status, 'CANCEL_REQUESTED');

  await webhook.handle({
    action: 'reserve_cancel',
    detail: {
      reservationId: 777,
      report: cancelReport({ totalReturnToCustomer: 1000 }),
    },
  });
  await rejects(() => cancels.approve(id, 'admin1', 1000, 'تأیید دستی'), 409);
  assert.equal(db.bookings.get('b1').status, 'CANCEL_REQUESTED');
  assert.equal(db.cancelRequests.get(id).status, 'PENDING');
  assert.equal(db.cancelRequests.get(id).refundAmount, null);
  assert.deepEqual(refunds(db), []);
});

test('toCancelInfo and cancel request writes sanitize supplier/gateway names in note', async () => {
  const info = toCancelInfo({
    status: 'APPROVED',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    decidedAt: new Date('2026-01-02T00:00:00Z'),
    note: 'رزرو از سمت هتل‌یار لغو شد',
    refundAmount: 37500000n,
  });
  assert.equal(info?.note, 'رزرو از سمت هتل لغو شد');
  assert.doesNotMatch(info?.note ?? '', /هتل.?یار|اقامت|تومن|worldgds|grs/i);

  const { db, cancels } = cancelSetup();
  db.bookings.get('b1').provider = 'eg';
  await cancels.request('emp', 'b1');
  const id = [...db.cancelRequests.keys()][0];
  await cancels.approve(id, 'admin1', 700, 'تأیید از سمت اقامت۲۴');
  assert.equal(db.cancelRequests.get(id).note, 'تأیید از سمت هتل');
  assert.equal(db.bookings.get('b1').statusNote, 'تأیید از سمت هتل');

  const setup2 = cancelSetup();
  await setup2.cancels.request('emp', 'b1');
  const id2 = [...setup2.db.cancelRequests.keys()][0];
  await setup2.cancels.reject(id2, 'admin1', 'رد از سمت هتل‌یار');
  assert.equal(setup2.db.cancelRequests.get(id2).note, 'رد از سمت هتل');
});

test('pending sync: atomic confirmation/rejection, no second SMS or credit after replay', async () => {
  for (const status of ['1', -1]) {
    const db = createDb();
    seedMixed(db);
    const sent: string[] = [];
    db.employee = { findUnique: async () => ({ phone: '09120000000' }) };
    const { webhook } = services(db);
    (webhook as any).sms = {
      notifyTourism: (_: string, n: any) => sent.push(n.event),
    };
    const report = {
      reservationId: 777,
      status,
      totalNights: status === -1 ? '' : '1',
    };
    const sync = new HotelyarStatusSync(
      db,
      { report: async () => report } as any,
      webhook,
    );
    const snapshot = { ...db.bookings.get('b1') };
    assert.equal(
      (await sync.syncBooking(snapshot, false)).result,
      'would-apply',
    );
    assert.equal(sent.length, 0);
    const results = await Promise.all([
      sync.syncBooking(snapshot, true),
      sync.syncBooking(snapshot, true),
    ]);
    assert.equal(results.filter((r) => r.result === 'applied').length, 1);
    await webhook.handle({
      action: status === -1 ? 'reserve_reject' : 'reserve',
      detail: { reservationId: 777, report },
    });
    assert.equal(sent.length, 1);
    assert.match(sent[0], status === -1 ? /HOTEL_REJECTED/ : /HOTEL_CONFIRMED/);
    assert.equal(
      db.bookings.get('b1').status,
      status === -1 ? 'REJECTED' : 'CONFIRMED',
    );
    assert.equal(
      db.bookings.get('b1').refundedAmount,
      status === -1 ? 1000n : null,
    );
    assert.equal(refunds(db).length, status === -1 ? 2 : 0);
  }
});

test('pending confirmation requires active nights and a clear positive status', async () => {
  for (const report of [
    { status: 1 },
    { status: 1, totalNights: '' },
    { status: 0, totalNights: 2 },
    { status: 1, totalNights: -1 },
  ]) {
    const db = createDb();
    seedMixed(db);
    const { sync } = services(db, { reservationId: 777, ...report });
    await sync.syncBooking(db.bookings.get('b1'), true);
    assert.equal(db.bookings.get('b1').status, 'PENDING');
    assert.deepEqual(refunds(db), []);
  }
});

test('employee refresh is owner scoped and shares the 60s limit with polling', async (t) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = {
    ...env,
    GDS_MODE: 'mock',
    SMS_MODE: 'console',
    HOTELYAR_STATUS_SYNC: 'apply',
  };
  const db = createDb();
  seedMixed(db);
  db.bookings.get('b1').checkin = new Date('2099-01-01');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  const gds = {
    report: async () => {
      calls++;
      return { reservationId: 777, status: 0 };
    },
  };
  const sync = new HotelyarStatusSync(db, gds as any, services(db).webhook);
  await sync.refresh('other', 'b1');
  assert.equal(calls, 0);
  await Promise.all([
    sync.refresh('emp', 'b1'),
    sync.refresh('emp', 'b1'),
    sync.pollPending(),
  ]);
  now += 59_999;
  assert.equal((await sync.refresh('emp', 'b1')).retryAfter, 1);
  assert.equal(calls, 1);
  now++;
  await sync.refresh('emp', 'b1');
  assert.equal(calls, 2);
});

test('live defaults to apply, explicit opt-out wins, mock never defaults to apply', (t) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = { ...env, GDS_MODE: 'live', HOTELYAR_STATUS_SYNC: '' };
  assert.equal(hotelyarSyncMode(), 'apply');
  process.env.HOTELYAR_STATUS_SYNC = 'off';
  assert.equal(hotelyarSyncMode(), 'off');
  process.env.HOTELYAR_STATUS_SYNC = '';
  process.env.GDS_MODE = 'mock';
  process.env.SMS_MODE = 'console';
  assert.equal(hotelyarSyncMode(), 'dry-run');
  process.env.SMS_MODE = 'smsir';
  assert.equal(hotelyarSyncMode(), 'off');
});

test('eg: only matching pending reports apply once, even with concurrent refresh', async (t) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = {
    ...env,
    GRS_MODE: 'live',
    GDS_MODE: 'live',
    TOURISM_PROVIDER_BOOKING: 'enabled',
  };
  for (const status of ['booked', 'definite', 'overbooking', 'rejected']) {
    const db = createDb();
    seedMixed(db);
    const sent: string[] = [];
    db.employee = { findUnique: async () => ({ phone: '09120000000' }) };
    const { webhook } = services(db);
    (webhook as any).sms = {
      notifyTourism: (_: string, n: any) => sent.push(n.event),
    };
    const row = db.bookings.get('b1');
    Object.assign(row, { provider: 'eg', payable: 1000n });
    const snapshot = { ...row };
    const details = {
      status,
      confirmation_code: 'bad',
      agency_confirmation_code: 'REF1',
      total_sales_price: 1000,
    };
    const sync = new HotelyarStatusSync(db, {} as any, webhook, {
      reserveDetails: async () => details,
    } as any);
    assert.equal((await sync.syncBooking(snapshot, true)).result, 'mismatch');
    details.confirmation_code = '777';
    details.total_sales_price = 999;
    assert.equal((await sync.syncBooking(snapshot, true)).result, 'mismatch');
    details.total_sales_price = 1000;
    const results = await Promise.all([
      sync.syncBooking(snapshot, true),
      sync.syncBooking(snapshot, true),
    ]);
    assert.equal(results.filter((r) => r.result === 'applied').length, 1);
    const rejected = ['overbooking', 'rejected'].includes(status);
    assert.equal(row.status, rejected ? 'REJECTED' : 'CONFIRMED');
    assert.equal(row.refundedAmount, rejected ? 1000n : null);
    assert.equal(sent.length, 1);
  }
});

test('eg: only a complete and valid quote may be shown', () => {
  const { db } = cancelSetup();
  const booking = db.bookings.get('b1');
  Object.assign(booking, { provider: 'eg', payable: 1000n });
  const quote = (fees: unknown[], extra = {}) =>
    egPenalty(booking, {
      confirmation_code: '777',
      total_sales_price: 1000,
      rooms: fees.map((total_cancellation_fee) => ({ total_cancellation_fee })),
      ...extra,
    } as any);
  assert.equal(quote([0, 200, 300]), 500n);
  assert.equal(quote([0]), 0n);
  assert.equal(quote([], { total_cancellation_fee: 350 }), 350n);
  assert.equal(quote([200], { total_canellation_fee: 300 }), 300n);
  assert.equal(quote([200], { total_canellation_fee: -1 }), null);
  assert.equal(quote([200], { confirmation_code: 'bad' }), null);
  for (const fees of [[], [100, undefined], [null], [-1], [1.5], [900, 101]]) {
    assert.equal(quote(fees), null);
  }
});

test('eg: delayed room quote reaches employee list without replaying cancel', async (t) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = {
    ...env,
    GRS_MODE: 'live',
    GDS_MODE: 'live',
    TOURISM_PROVIDER_BOOKING: 'enabled',
  };
  const { db, webhook } = cancelSetup();
  const booking = db.bookings.get('b1');
  Object.assign(booking, { provider: 'eg', payable: 1000n });
  db.hotelCancelRequest.findUniqueOrThrow = db.hotelCancelRequest.findUnique;
  db.hotelCancelRequest.findMany = async () =>
    [...db.cancelRequests.values()].map((row) => ({ ...row, booking }));
  let posts = 0;
  let reads = 0;
  const details = {
    confirmation_code: '777',
    total_sales_price: 1000,
    status: 'canceling',
  };
  const grs = {
    cancel: async () => {
      posts++;
      return details;
    },
    reserveDetails: async () => {
      reads++;
      return {
        ...details,
        rooms: [{ total_cancellation_fee: 40 }, { total_cancellation_fee: 60 }],
      };
    },
  };
  const sent: any[] = [];
  db.employee = { findUnique: async () => ({ phone: '09120000000' }) };
  const service = new HotelCancelService(
    db,
    webhook,
    { notifyTourism: (_: string, n: any) => sent.push(n) } as any,
    grs as any,
  );
  const initial = await service.request('emp', 'b1');
  assert.equal(initial.autoUpdate, true);
  assert.equal(initial.penalty, undefined);
  await Promise.all([service.reconcileRequests(), service.reconcileRequests()]);
  assert.equal(posts, 1);
  assert.equal(reads, 1);
  await service.reconcileRequests();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    sent.map((n) => n.event),
    ['HOTEL_CANCEL_REQUESTED', 'HOTEL_QUOTE'],
  );
  assert.equal(sent[1].amount, 100n);
  assert.equal(toCancelInfo([...db.cancelRequests.values()][0])?.penalty, 100);
  assert.equal(booking.status, 'CANCEL_REQUESTED');
  assert.equal(refunds(db).length, 0);
});

test('eg: employee sees fee, stale fee is blocked, accept or decline once', async (t) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = {
    ...env,
    GRS_MODE: 'live',
    GDS_MODE: 'live',
    TOURISM_PROVIDER_BOOKING: 'enabled',
  };
  for (const accept of [true, false]) {
    const { db, webhook } = cancelSetup();
    const booking = db.bookings.get('b1');
    Object.assign(booking, { provider: 'eg', payable: 1000n });
    const current = () => [...db.cancelRequests.values()][0];
    db.hotelCancelRequest.findUniqueOrThrow = db.hotelCancelRequest.findUnique;
    db.hotelCancelRequest.findFirst = async ({ where }: any) => {
      const { booking: filter, ...rest } = where;
      return matches(current(), rest) && matches(booking, filter)
        ? { ...current(), booking }
        : null;
    };
    const d = {
      confirmation_code: '777',
      total_sales_price: 1000,
      total_canellation_fee: 200,
      status: 'canceling',
    };
    let calls = 0;
    const grs = {
      cancel: async () => d,
      reserveDetails: async () => d,
      acceptCancel: async () => {
        calls++;
        return { ...d, status: 'canceled' };
      },
      rejectCancel: async () => {
        calls++;
        return { ...d, status: 'cancellation_rejected' };
      },
    };
    const service = new HotelCancelService(db, webhook, undefined, grs as any);
    const quote = await service.request('emp', 'b1');
    assert.equal(quote.penalty, 200);
    assert.equal(quote.autoUpdate, true);
    assert.equal(refunds(db).length, 0);
    await rejects(
      () => service.decide('other', 'b1', accept, 200, quote.createdAt),
      409,
    );
    await rejects(
      () => service.decide('emp', 'b1', accept, 0, quote.createdAt),
      409,
    );
    assert.equal(calls, 0);
    const decide = () =>
      service.decide('emp', 'b1', accept, 200, quote.createdAt);
    await Promise.allSettled([decide(), decide()]);
    assert.equal(calls, 1);
    assert.equal(booking.status, accept ? 'CANCELED' : 'CONFIRMED');
    assert.equal(booking.refundedAmount, accept ? 800n : null);
  }
});

test('ordinary hold rejection throws to UPG for a full refund', async () => {
  const db = createDb();
  seedMixed(db, 'HOLD');
  const service = Object.create(TourismService.prototype);
  service.prisma = db;
  service.logger = { error: () => undefined };
  service.providers = {
    byKey: () => ({ confirm: async () => ({ status: 'REJECTED' }) }),
  };
  await assert.rejects(service.finalizeHold('b1', 'eg', '777'), {
    name: 'HotelHoldRejected',
  });
  assert.equal(await service.finalizeHold('b1', 'eg', '777'), 'REJECTED');
  assert.equal(db.bookings.get('b1').status, 'REJECTED');
  assert.equal(db.bookings.get('b1').refundedAmount, 1000n);
});
