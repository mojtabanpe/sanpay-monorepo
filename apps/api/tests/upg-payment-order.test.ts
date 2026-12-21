import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../src/app/prisma/prisma.service';
import { GatewayRegistry } from '../src/app/upg/gateways/gateway.registry';
import { splitRefund } from '../src/app/upg/card-refund.service';
import { AdminTourismSplitService } from '../src/app/admin/admin-tourism-split.service';
import { gatewayRef, UpgService } from '../src/app/upg/upg.service';

/**
 * ترتیب پرداخت گردشگری: ماندهٔ نقدی (کیف شخصی، خودکار و کامل) → کیف
 * گردشگری (قابل تنظیم) → کارت. خرید فروشگاهی ترتیب قبلی را نگه می‌دارد.
 */

type Purpose = 'STORE' | 'HOTEL' | 'FLIGHT';

const future = new Date(Date.now() + 3_600_000);

function setup(options: {
  purpose: Purpose;
  amount: number;
  welfare?: number;
  personal?: number;
}) {
  const intent = {
    id: 'intent-1',
    employeeId: 'emp-1',
    purpose: options.purpose,
    status: 'PENDING',
    amount: BigInt(options.amount),
    allowedAllocationIds: ['welfare-1'],
    expiresAt: future,
    publicOrigin: null,
  };
  const updates: unknown[] = [];
  const db = {
    paymentIntent: {
      findUnique: async () => intent,
      update: async (args: unknown) => {
        updates.push(args);
        return intent;
      },
      updateMany: async () => ({ count: 0 }),
    },
    walletAllocation: {
      findMany: async () =>
        options.welfare
          ? [
              {
                id: 'welfare-1',
                cap: BigInt(options.welfare),
                spent: 0n,
                definition: { name: 'گردشگری', icon: 'travel' },
              },
            ]
          : [],
      findFirst: async () =>
        options.personal
          ? { id: 'personal-1', cap: BigInt(options.personal), spent: 0n }
          : null,
    },
  };
  const service = new UpgService(
    db as unknown as PrismaService,
    { available: true } as unknown as GatewayRegistry,
  );
  const calls: { settle: number; gateway: number[] } = {
    settle: 0,
    gateway: [],
  };
  const internals = service as unknown as Record<string, unknown>;
  internals['settle'] = async () => {
    calls.settle += 1;
  };
  internals['view'] = async () => ({ id: intent.id });
  internals['startGateway'] = async (_: unknown, amount: number) => {
    calls.gateway.push(amount);
    return { kind: 'redirect', url: 'https://bank.example/pay' };
  };
  const sourcesFor = () =>
    (
      internals['sourcesFor'] as (
        i: unknown,
      ) => Promise<
        { allocationId: string; kind: string; locked?: boolean; max: number }[]
      >
    ).call(service, intent);
  const suggest = async () =>
    (
      internals['suggest'] as (
        i: unknown,
        s: unknown,
      ) => { allocationId: string; amount: number }[]
    ).call(service, intent, await sourcesFor());
  return { service, calls, updates, sourcesFor, suggest };
}

test('tourism: personal cash comes first and is locked; suggest fills it before the tourism wallet', async () => {
  for (const purpose of ['HOTEL', 'FLIGHT'] as const) {
    const { sourcesFor, suggest } = setup({
      purpose,
      amount: 1_000,
      welfare: 600,
      personal: 300,
    });
    const sources = await sourcesFor();
    assert.deepEqual(
      sources.map((s) => [s.allocationId, s.kind, !!s.locked]),
      [
        ['personal-1', 'PERSONAL', true],
        ['welfare-1', 'WELFARE', false],
      ],
    );
    assert.deepEqual(await suggest(), [
      { allocationId: 'personal-1', amount: 300 },
      { allocationId: 'welfare-1', amount: 600 },
    ]);
  }
});

test('store: order is unchanged (welfare first, personal last, not locked)', async () => {
  const { sourcesFor, service, calls } = setup({
    purpose: 'STORE',
    amount: 500,
    welfare: 600,
    personal: 300,
  });
  const sources = await sourcesFor();
  assert.deepEqual(
    sources.map((s) => [s.allocationId, !!s.locked]),
    [
      ['welfare-1', false],
      ['personal-1', false],
    ],
  );
  // بدون سطر شخصی هم پذیرفته می‌شود
  await service.pay('emp-1', 'intent-1', [
    { allocationId: 'welfare-1', amount: 500 },
  ]);
  assert.equal(calls.settle, 1);
});

test('tourism pay rejects a missing, partial or excessive personal line', async () => {
  const cases = [
    [{ allocationId: 'welfare-1', amount: 600 }],
    [
      { allocationId: 'personal-1', amount: 100 },
      { allocationId: 'welfare-1', amount: 600 },
    ],
  ];
  for (const lines of cases) {
    const { service, calls, updates } = setup({
      purpose: 'HOTEL',
      amount: 1_000,
      welfare: 600,
      personal: 300,
    });
    await assert.rejects(
      service.pay('emp-1', 'intent-1', lines),
      BadRequestException,
    );
    assert.equal(updates.length, 0, 'plan must not be saved');
    assert.equal(calls.settle + calls.gateway.length, 0);
  }
});

test('tourism pay: full personal + chosen tourism share + card for the rest', async () => {
  const { service, calls, updates } = setup({
    purpose: 'HOTEL',
    amount: 1_000,
    welfare: 600,
    personal: 300,
  });
  await service.pay(
    'emp-1',
    'intent-1',
    [
      { allocationId: 'personal-1', amount: 300 },
      { allocationId: 'welfare-1', amount: 200 },
    ],
    { quotedFee: 11000 },
  );
  assert.deepEqual(calls.gateway, [500]);
  const data = (updates[0] as { data: { gatewayAmount: bigint } }).data;
  assert.equal(data.gatewayAmount, 500n);
});

test('personal cash covering the whole amount settles with no gateway (no zero-rial payment)', async () => {
  const { service, calls, suggest } = setup({
    purpose: 'FLIGHT',
    amount: 250,
    welfare: 600,
    personal: 300,
  });
  assert.deepEqual(await suggest(), [
    { allocationId: 'personal-1', amount: 250 },
  ]);
  await service.pay('emp-1', 'intent-1', [
    { allocationId: 'personal-1', amount: 250 },
  ]);
  assert.equal(calls.settle, 1);
  assert.deepEqual(calls.gateway, []);
});

test('startGateway refuses a zero or negative card share', async () => {
  const service = new UpgService(
    {} as PrismaService,
    { available: true } as unknown as GatewayRegistry,
  );
  const start = (
    service as unknown as Record<
      string,
      (i: unknown, amount: number) => Promise<unknown>
    >
  )['startGateway'];
  for (const amount of [0, -10]) {
    await assert.rejects(
      start.call(service, { id: 'i', employeeId: 'e' }, amount),
      BadRequestException,
    );
  }
});

test('refund returns the personal share first, then the tourism wallet', async () => {
  const spent: Record<string, bigint> = {
    'personal-1': 300n,
    'welfare-1': 200n,
  };
  const refunds: { allocationId: string; amount: bigint }[] = [];
  const db = {
    transaction: {
      findMany: async () => [
        {
          type: 'PURCHASE',
          amount: 300n,
          allocationId: 'personal-1',
          allocation: { definition: { kind: 'PERSONAL' } },
        },
        {
          type: 'PURCHASE',
          amount: 200n,
          allocationId: 'welfare-1',
          allocation: { definition: { kind: 'TOURISM' } },
        },
      ],
      create: async (args: {
        data: { allocationId: string; amount: bigint };
      }) => {
        refunds.push({
          allocationId: args.data.allocationId,
          amount: args.data.amount,
        });
      },
    },
    walletAllocation: {
      findUniqueOrThrow: async (args: { where: { id: string } }) => ({
        id: args.where.id,
        employeeId: 'emp-1',
        spent: spent[args.where.id],
      }),
      update: async () => ({}),
    },
    paymentIntent: { update: async () => ({}) },
  };
  const service = new UpgService(
    db as unknown as PrismaService,
    new GatewayRegistry(),
  );
  const back = await service.refund('intent-1', 400, 'test', db as never);
  assert.equal(back, 400n);
  assert.deepEqual(refunds, [
    { allocationId: 'personal-1', amount: 300n },
    { allocationId: 'welfare-1', amount: 100n },
  ]);
});

test('gateway rejects missing or stale fee before updating the plan', async () => {
  const { service, updates } = setup({ purpose: 'FLIGHT', amount: 50000 });
  for (const quotedFee of [undefined, 0, 12000]) {
    await assert.rejects(
      service.pay('emp-1', 'intent-1', [], { quotedFee }),
      /کارمزد/,
    );
  }
  assert.equal(updates.length, 0);
});

test('gross gateway charge survives config changes, only principal refundable', async () => {
  const sent: number[] = [];
  let saved: any;
  const service = new UpgService(
    {
      employee: { findUniqueOrThrow: async () => ({ phone: 'test' }) },
      gatewayPayment: {
        create: async ({ data }: any) =>
          (saved = { ...data, id: 'payment', refundedAmount: 0n }),
        update: async () => ({}),
      },
      paymentIntent: { updateMany: async () => ({ count: 1 }) },
    } as never,
    {
      candidates: () => [
        {
          key: 'mock',
          simulated: true,
          create: async ({ amountRial }: any) => {
            sent.push(amountRial);
            return { ref: 'test', redirectUrl: 'https://example.invalid' };
          },
        },
      ],
    } as never,
  );
  const original = process.env.GATEWAY_BANK_FEE_RIALS;
  try {
    for (const fee of [11000, 15000, 0]) {
      process.env.GATEWAY_BANK_FEE_RIALS = String(fee);
      await (service as any).startGateway(
        { id: 'intent', employeeId: 'emp' },
        50000,
      );
      delete process.env.GATEWAY_BANK_FEE_RIALS;
      assert.equal(sent.pop(), 50000 + fee);
      assert.equal(saved.bankFee, BigInt(fee));
      assert.equal(gatewayRef(saved).amountRial, 50000 + fee);
      assert.equal(splitRefund([saved], 100000n, () => true).total, 50000n);
      assert.equal(
        splitRefund([saved], 100000n, () => false).total,
        fee ? 0n : 50000n,
      );
    }
  } finally {
    if (original === undefined) delete process.env.GATEWAY_BANK_FEE_RIALS;
    else process.env.GATEWAY_BANK_FEE_RIALS = original;
  }
});

test('tourism invoice excludes bank fee after refund', async () => {
  const service = new AdminTourismSplitService({
    paymentIntent: {
      findMany: async () => [
        {
          id: 'test',
          employeeId: 'e',
          employee: {},
          amount: 50000n,
          createdAt: new Date(),
          gatewayPayments: [{ bankFee: 11000n }],
          transactions: ['PURCHASE', 'REFUND'].map((type) => ({
            type,
            amount: 50000n,
            allocation: { definition: { kind: 'PERSONAL' } },
          })),
        },
      ],
    },
  } as never);
  const report = await service.report({});
  assert.equal(report.totals.bankFee, 11000);
  assert.equal(report.totals.invoiceBase, 0);
  assert.equal(report.totals.total, 50000);
  assert.ok((await service.excel({})).length > 0);
});
