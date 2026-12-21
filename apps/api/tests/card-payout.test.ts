import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { cardPayoutState } from '@sanpay/models';
import { GatewayPayment } from '../src/generated/prisma/client';
import { PrismaService } from '../src/app/prisma/prisma.service';
import {
  CardRefundService,
  splitRefund,
} from '../src/app/upg/card-refund.service';
import { GatewayRegistry } from '../src/app/upg/gateways/gateway.registry';

// فقط درگاه شبیه‌ساز؛ هیچ درخواست واقعی به تومان نمی‌رود
process.env.UPG_GATEWAYS = 'mock';
process.env.UPG_MOCK_REFUND_RESULT = 'success';

type Call = { op: string; args: unknown };

function payment(
  id: string,
  amount: bigint,
  refunded: bigint,
  maskedCard: string,
): GatewayPayment {
  return {
    id,
    intentId: `intent-${id}`,
    employeeId: 'emp-1',
    gateway: 'mock',
    status: 'VERIFIED',
    amount,
    refundedAmount: refunded,
    maskedCard,
  } as unknown as GatewayPayment;
}

/**
 * Prisma ساختگی با Proxy: هر متدی که فهرست نشده یک نوشتن/خواندن بی‌اثر است و
 * در `calls` ثبت می‌شود تا ببینیم چه چیزی (و با چه مبلغی) نوشته شد.
 */
function fakePrisma(options: {
  cap: bigint;
  spent: bigint;
  payments: GatewayPayment[];
}) {
  const calls: Call[] = [];
  const personal = { id: 'personal-1', cap: options.cap, spent: options.spent };
  const known: Record<string, Record<string, (args: unknown) => unknown>> = {
    walletAllocation: {
      findFirst: () => personal,
      updateMany: () => ({ count: 1 }),
    },
    gatewayPayment: {
      findMany: () => options.payments,
      updateMany: () => ({ count: 1 }),
    },
    gatewayRefund: {
      create: (args) => ({
        id: `ref-${calls.length}`,
        status: 'SUBMITTING',
        ref: null,
        ...(args as { data: object }).data,
      }),
      findMany: () => [],
      updateMany: () => ({ count: 1 }),
    },
  };
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) => async (args: unknown) => {
          calls.push({ op: `${name}.${method}`, args });
          return known[name]?.[method]?.(args) ?? {};
        },
      },
    );
  const db: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_target, name: string) =>
        name === '$transaction'
          ? async <T>(run: (tx: unknown) => Promise<T>) => run(db)
          : name === 'then'
            ? undefined
            : model(name),
    },
  );
  return { prisma: db as unknown as PrismaService, calls };
}

test('splitRefund: oldest first, each payment up to amount − refunded', () => {
  const payments = [
    payment('a', 100_000n, 60_000n, '6037-…-1111'),
    payment('b', 500_000n, 0n, '6219-…-2222'),
  ];
  const { parts, total } = splitRefund(payments, 200_000n, () => true);
  assert.equal(total, 200_000n);
  assert.deepEqual(
    parts.map((part) => [part.payment.id, part.take]),
    [
      ['a', 40_000n],
      ['b', 160_000n],
    ],
  );
});

test('splitRefund: a gateway without partial refund only takes a whole payment', () => {
  const payments = [payment('a', 100_000n, 0n, 'x')];
  assert.equal(splitRefund(payments, 60_000n, () => false).total, 0n);
  assert.equal(splitRefund(payments, 100_000n, () => false).total, 100_000n);
});

test('preview groups the whole balance per destination card and writes nothing', async () => {
  const { prisma, calls } = fakePrisma({
    cap: 700_000n,
    spent: 0n,
    payments: [
      payment('a', 300_000n, 0n, '6037-…-1111'),
      payment('b', 200_000n, 0n, '6219-…-2222'),
      payment('c', 500_000n, 0n, '6037-…-1111'),
    ],
  });
  const preview = await new CardRefundService(
    prisma,
    new GatewayRegistry(),
  ).preview('emp-1');
  assert.equal(preview.balance, 700_000);
  assert.equal(preview.amount, 700_000);
  assert.equal(preview.bankFee, 11000);
  assert.equal(preview.netAmount, 689000);
  assert.deepEqual(preview.cards, [
    { maskedCard: '6037-…-1111', amount: 489_000 },
    { maskedCard: '6219-…-2222', amount: 200_000 },
  ]);
  assert.ok(
    calls.every((call) => /\.(findFirst|findMany)$/.test(call.op)),
    'preview must only read',
  );
});

test("request('all') takes the amount from the server-side balance, not the client", async () => {
  const { prisma, calls } = fakePrisma({
    cap: 450_000n,
    spent: 100_000n,
    payments: [payment('a', 1_000_000n, 0n, '6037-…-1111')],
  });
  await new CardRefundService(prisma, new GatewayRegistry()).request(
    'emp-1',
    'all',
    { quotedAmount: 350000, quotedFee: 11000 },
  );
  const withdrawal = calls.find(
    (call) =>
      call.op === 'transaction.create' &&
      (call.args as { data: { type: string } }).data.type === 'WITHDRAWAL',
  );
  assert.equal(
    (withdrawal?.args as { data: { amount: bigint } }).data.amount,
    350_000n,
  );
  const debit = calls.find((call) => call.op === 'walletAllocation.updateMany');
  assert.deepEqual((debit?.args as { data: unknown }).data, {
    cap: 100_000n,
  });
});

test("request('all') with a balance no gateway can return is refused and moves nothing", async () => {
  const { prisma, calls } = fakePrisma({
    cap: 80_000n,
    spent: 0n,
    payments: [],
  });
  await assert.rejects(
    new CardRefundService(prisma, new GatewayRegistry()).request(
      'emp-1',
      'all',
      { quotedAmount: 80000, quotedFee: 11000 },
    ),
    (error: unknown) =>
      error instanceof BadRequestException && /واحد رفاه/.test(error.message),
  );
  assert.ok(
    !calls.some((call) =>
      /(create|update|updateMany)$/.test(call.op.split('.')[1] ?? ''),
    ),
  );
});

test('dashboard state groups: FAILED/DENIED = credited back, UNKNOWN = needs review', () => {
  assert.equal(cardPayoutState('SUCCEEDED'), 'SUCCEEDED');
  assert.equal(cardPayoutState('FAILED'), 'CREDITED_BACK');
  assert.equal(cardPayoutState('DENIED'), 'CREDITED_BACK');
  assert.equal(cardPayoutState('UNKNOWN'), 'NEEDS_REVIEW');
  assert.equal(cardPayoutState('PENDING'), 'IN_PROGRESS');
  assert.equal(cardPayoutState('SUBMITTING'), 'IN_PROGRESS');
});

test('one fee across multiple cards and exact gross debit', async () => {
  const { prisma, calls } = fakePrisma({
    cap: 10000000n,
    spent: 0n,
    payments: [
      payment('a', 4000000n, 0n, '1111'),
      payment('b', 6000000n, 0n, '2222'),
    ],
  });
  await new CardRefundService(prisma, new GatewayRegistry()).request(
    'emp-1',
    10000000,
    { quotedAmount: 10000000, quotedFee: 11000 },
  );
  const rows = calls
    .filter((c) => c.op === 'gatewayRefund.create')
    .map(
      (c) =>
        (
          c.args as {
            data: { bankFee: bigint; amount: bigint; payoutId: string };
          }
        ).data,
    );
  assert.equal(rows.length, 2);
  assert.ok(rows[0].payoutId && rows[0].payoutId === rows[1].payoutId);
  assert.equal(rows[0].amount + rows[1].amount, 9989000n);
  assert.equal(rows[0].bankFee + rows[1].bankFee, 11000n);
  const debit = calls.find((c) => c.op === 'walletAllocation.updateMany');
  assert.deepEqual((debit?.args as { data: unknown }).data, { cap: 0n });
});

test('rejects insufficient or changed payout quote before writes', async () => {
  for (const [amount, quotedAmount, quotedFee] of [
    [11000, 11000, 11000],
    [10000, 10000, 11000],
    [80000, 79000, 11000],
    [80000, 80000, 0],
  ]) {
    const { prisma, calls } = fakePrisma({
      cap: BigInt(amount),
      spent: 0n,
      payments: [payment('a', 100000n, 0n, '1111')],
    });
    const service = new CardRefundService(prisma, new GatewayRegistry());
    if (amount <= 11000)
      assert.equal((await service.preview('emp-1')).netAmount, 0);
    await assert.rejects(
      service.request('emp-1', 'all', { quotedAmount, quotedFee }),
      /کارمزد/,
    );
    assert.ok(!calls.some((c) => /create|update/.test(c.op)));
  }
});
