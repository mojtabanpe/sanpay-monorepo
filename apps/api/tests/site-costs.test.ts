import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { Reflector } from '@nestjs/core';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  RequestMethod,
  UnauthorizedException,
} from '@nestjs/common';
import { ExecutionContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { validate } from 'class-validator';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AdminJwtGuard } from '../src/app/admin/admin-jwt.guard';
import { AdminSiteCostsController } from '../src/app/admin/admin.controller';
import { AdminSiteCostsService } from '../src/app/admin/admin-site-costs.service';
import {
  CreateSiteCostDto,
  UpdateSiteCostDto,
} from '../src/app/admin/dto/site-cost.dto';
import { PrismaService } from '../src/app/prisma/prisma.service';

// ─── Guard: 401 بدون توکن، 403 برای هر نقش غیر از SUPER_ADMIN ───────────────

function guardRun(options: { token?: string; role?: string } = {}) {
  const row = {
    id: 'admin-1',
    role: options.role ?? 'ADMIN',
    permissions: [],
    isActive: true,
  };
  const prisma = { admin: { findUnique: async () => row } };
  const jwt = {
    verifyAsync: async () => ({ sub: row.id, role: 'admin', scope: row.role }),
  };
  const request = {
    method: 'GET',
    headers:
      options.token === undefined
        ? {}
        : { authorization: `Bearer ${options.token ?? 'x'}` },
  };
  const context = {
    getHandler: () => AdminSiteCostsController.prototype.list,
    getClass: () => AdminSiteCostsController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return new AdminJwtGuard(
    jwt as unknown as JwtService,
    new Reflector(),
    prisma as unknown as PrismaService,
  ).canActivate(context);
}

test('site-costs endpoints reject anonymous requests with 401', async () => {
  await assert.rejects(guardRun({ token: undefined }), UnauthorizedException);
});

test('site-costs endpoints reject ADMIN and VIEWER with 403', async () => {
  await assert.rejects(
    guardRun({ token: 't', role: 'ADMIN' }),
    ForbiddenException,
  );
  await assert.rejects(
    guardRun({ token: 't', role: 'VIEWER' }),
    ForbiddenException,
  );
});

test('site-costs endpoints allow SUPER_ADMIN', async () => {
  assert.equal(await guardRun({ token: 't', role: 'SUPER_ADMIN' }), true);
});

// ─── Audit wiring: write endpoints are mutation methods (interceptor logs them)
// and the migration attaches the capture_admin_write trigger to "SiteCost" ──────

test('site-costs audit wiring: mutation handlers + DB trigger on SiteCost', () => {
  const proto = AdminSiteCostsController.prototype as unknown as Record<
    string,
    unknown
  >;
  for (const [method, verb] of [
    ['create', 'POST'],
    ['update', 'PATCH'],
    ['remove', 'DELETE'],
  ] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(
      AdminSiteCostsController.prototype,
      method,
    );
    assert.ok(descriptor, `${method} must exist`);
    const path = Reflect.getMetadata('path', descriptor.value);
    const requestMethod = Reflect.getMetadata(
      'method',
      descriptor.value,
    );
    assert.equal(
      requestMethod,
      { POST: RequestMethod.POST, PATCH: RequestMethod.PATCH, DELETE: RequestMethod.DELETE }[
        verb
      ],
    );
    assert.ok(path !== undefined);
  }
  assert.ok(proto);
  const migration = readFileSync(
    new URL(
      '../prisma/migrations/20261230170000_site_costs/migration.sql',
      import.meta.url,
    ),
    'utf8',
  );
  assert.match(
    migration,
    /CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "SiteCost".*capture_admin_write\('هزینه سایت'\)/s,
  );
  // Free text must never be serialized into audit snapshots.
  assert.doesNotMatch(migration, /'description',|'note',/);
});

// ─── DTO validation ─────────────────────────────────────────────────────────

test('create DTO rejects negative amounts, unknown periods and malformed dates', async () => {
  const base = {
    title: 'رفع باگ درگاه',
    amount: 1000,
    workDate: '2026-12-30',
  };
  const negative = Object.assign(new CreateSiteCostDto(), {
    ...base,
    amount: -5,
  });
  assert.ok((await validate(negative)).some((e) => e.property === 'amount'));
  const badPeriod = Object.assign(new CreateSiteCostDto(), {
    ...base,
    period: 'FREE',
  });
  assert.ok((await validate(badPeriod)).some((e) => e.property === 'period'));
  const badDate = Object.assign(new CreateSiteCostDto(), {
    ...base,
    workDate: '30-12-2026',
  });
  assert.ok((await validate(badDate)).some((e) => e.property === 'workDate'));
  const emptyTitle = Object.assign(new CreateSiteCostDto(), {
    ...base,
    title: '   ',
  });
  assert.ok((await validate(emptyTitle)).some((e) => e.property === 'title'));
  const valid = Object.assign(new CreateSiteCostDto(), base);
  assert.deepEqual(await validate(valid), []);
});

test('update DTO rejects unknown payment status but allows partial input', async () => {
  const bad = Object.assign(new UpdateSiteCostDto(), { status: 'MAYBE' });
  assert.ok((await validate(bad)).some((e) => e.property === 'status'));
  const partial = Object.assign(new UpdateSiteCostDto(), { status: 'PAID' });
  assert.deepEqual(await validate(partial), []);
  assert.deepEqual(await validate(new UpdateSiteCostDto()), []);
});

// ─── Service: CRUD با Prisma mocked ────────────────────────────────────────

interface MockRow {
  id: string;
  title: string;
  description: string | null;
  period: 'WARRANTY' | 'SUPPORT';
  amount: bigint;
  workDate: Date;
  status: 'UNPAID' | 'PAID';
  paidAt: Date | null;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function makeRow(
  id: string,
  period: 'WARRANTY' | 'SUPPORT',
  status: 'UNPAID' | 'PAID',
  amount: bigint,
): MockRow {
  return {
    id,
    title: `کار ${id}`,
    description: null,
    period,
    amount,
    workDate: new Date('2026-12-30T12:00:00Z'),
    status,
    paidAt: status === 'PAID' ? new Date('2026-12-31T12:00:00Z') : null,
    note: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeService(rows: MockRow[]) {
  const calls = {
    create: [] as unknown[],
    update: [] as unknown[],
    delete: [] as unknown[],
  };
  const prisma = {
    siteCost: {
      findMany: async (args: { where?: Record<string, unknown> }) =>
        rows.filter(
          (row) =>
            (!args?.where?.period || row.period === args.where.period) &&
            (!args?.where?.status || row.status === args.where.status),
        ),
      groupBy: async () =>
        (['UNPAID', 'PAID'] as const).map((status) => ({
          status,
          _sum: {
            amount: rows
              .filter((row) => row.status === status)
              .reduce((sum, row) => sum + row.amount, 0n),
          },
          _count: { _all: rows.filter((row) => row.status === status).length },
        })),
      findUnique: async (args: { where: { id: string } }) =>
        rows.find((row) => row.id === args.where.id) ?? null,
      create: async (args: { data: Record<string, unknown> }) => {
        calls.create.push(args);
        const now = new Date();
        const row = {
          id: `new-${calls.create.length}`,
          createdAt: now,
          updatedAt: now,
          description: null,
          note: null,
          paidAt: null,
          period: 'WARRANTY',
          status: 'UNPAID',
          ...args.data,
        } as MockRow;
        rows.push(row);
        return row;
      },
      update: async (args: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        calls.update.push(args);
        const row = rows.find((item) => item.id === args.where.id);
        if (!row) throw new Error('not found');
        Object.assign(row, args.data, { updatedAt: new Date() });
        return row;
      },
      delete: async (args: { where: { id: string } }) => {
        calls.delete.push(args);
        const index = rows.findIndex((item) => item.id === args.where.id);
        if (index < 0) throw new Error('not found');
        return rows.splice(index, 1)[0];
      },
    },
  };
  const service = new AdminSiteCostsService(
    prisma as unknown as PrismaService,
  );
  return { service, calls };
}

test('create applies WARRANTY/UNPAID defaults and trims input', async () => {
  const { service, calls } = makeService([]);
  const created = await service.create({
    title: '  رفع باگ درگاه  ',
    amount: 250000,
    workDate: '2026-12-30',
  });
  assert.equal(created.period, 'WARRANTY');
  assert.equal(created.status, 'UNPAID');
  assert.equal(created.paidAt, null);
  assert.equal(created.amount, 250000);
  assert.equal(created.title, 'رفع باگ درگاه');
  const data = (calls.create[0] as { data: { status: string } }).data;
  assert.equal(data.status, 'UNPAID');
});

test('update to PAID stamps paidAt once and back to UNPAID clears it', async () => {
  const rows = [makeRow('c1', 'WARRANTY', 'UNPAID', 1000n)];
  const { service, calls } = makeService(rows);
  const paid = await service.update('c1', { status: 'PAID' });
  assert.equal(paid.status, 'PAID');
  assert.ok(paid.paidAt);
  // تکرار PAID تاریخ تسویهٔ قبلی را حفظ می‌کند
  const again = await service.update('c1', { status: 'PAID' });
  assert.equal(again.paidAt, paid.paidAt);
  const unpaid = await service.update('c1', { status: 'UNPAID' });
  assert.equal(unpaid.status, 'UNPAID');
  assert.equal(unpaid.paidAt, null);
  assert.equal(calls.update.length, 3);
});

test('update and delete reject impossible dates and unknown ids', async () => {
  const rows = [makeRow('c1', 'WARRANTY', 'UNPAID', 1000n)];
  const { service } = makeService(rows);
  await assert.rejects(
    service.update('c1', { workDate: '2026-02-30' }),
    BadRequestException,
  );
  await assert.rejects(
    service.update('missing', { title: 'x' }),
    NotFoundException,
  );
  await assert.rejects(service.remove('missing'), NotFoundException);
});

test('create rejects an impossible work date', async () => {
  const { service } = makeService([]);
  await assert.rejects(
    service.create({ title: 'کار', amount: 1, workDate: '2026-02-30' }),
    BadRequestException,
  );
});

test('delete removes the row', async () => {
  const rows = [makeRow('c1', 'SUPPORT', 'UNPAID', 5000n)];
  const { service, calls } = makeService(rows);
  const result = await service.remove('c1');
  assert.deepEqual(result, { ok: true });
  assert.equal(rows.length, 0);
  assert.equal(calls.delete.length, 1);
});

test('list filters by period/status while summary aggregates all rows', async () => {
  const rows = [
    makeRow('a', 'WARRANTY', 'PAID', 1000n),
    makeRow('b', 'WARRANTY', 'UNPAID', 2000n),
    makeRow('c', 'SUPPORT', 'UNPAID', 4000n),
  ];
  const { service } = makeService(rows);
  const byPeriod = await service.list({ period: 'WARRANTY' });
  assert.deepEqual(
    byPeriod.items.map((item) => item.id).sort(),
    ['a', 'b'],
  );
  const byStatus = await service.list({ status: 'UNPAID' });
  assert.deepEqual(
    byStatus.items.map((item) => item.id).sort(),
    ['b', 'c'],
  );
  const all = await service.list({ period: 'WARRANTY' });
  assert.deepEqual(all.summary, {
    totalAmount: 7000,
    paidAmount: 1000,
    unpaidAmount: 6000,
    count: 3,
  });
});
