import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../src/app/prisma/prisma.service';
import { auditScope, auditContext } from '../src/app/prisma/audit';
import {
  AdminAuditInterceptor,
  AdminAuditController,
} from '../src/app/admin/admin-audit';
import { SmsService } from '../src/app/auth/sms.service';
import {
  AdminSettingsController,
  AdminAuthController,
  AdminCompaniesController,
} from '../src/app/admin/admin.controller';
import { AdminCompaniesService } from '../src/app/admin/admin-companies.service';
import { AdminAuthService } from '../src/app/admin/admin-auth.service';
import { AdminJwtGuard } from '../src/app/admin/admin-jwt.guard';

// Run only on a migrated, disposable PostgreSQL database. Audit rows are immutable.
test(
  'admin history',
  { skip: process.env.AUDIT_TEST_DB !== '1' },
  async (t) => {
    const jwt = new JwtService({ secret: randomUUID() });
    const mod = await Test.createTestingModule({
      controllers: [
        AdminSettingsController,
        AdminAuditController,
        AdminCompaniesController,
        AdminAuthController,
      ],
      providers: [
        {
          provide: SmsService,
          useValue: {
            sendTestPlainText: (phone: string) => ({ ok: phone.endsWith('1') }),
          },
        },
        PrismaService,
        AdminCompaniesService,
        AdminAuthService,
        AdminJwtGuard,
        { provide: JwtService, useValue: jwt },
        { provide: APP_INTERCEPTOR, useClass: AdminAuditInterceptor },
      ],
    }).compile();
    const app = mod.createNestApplication();
    await app.listen(0, '127.0.0.1');
    t.after(() => app.close());
    const url = await app.getUrl();
    const db = app.get(PrismaService);
    const password = randomUUID();
    const seed = {
      name: 'مدیر آزمون',
      username: randomUUID(),
      passwordHash: await bcrypt.hash(password, 4),
    };
    const actor = await db.admin.create({
      data: { ...seed, role: 'SUPER_ADMIN' },
    });
    const ctx = auditContext(actor, 'update');
    const run = <T>(fn: () => Promise<T>) =>
      auditScope.run(ctx, async () => fn());
    const login = await fetch(url + '/admin/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: actor.username, password }),
    });
    assert.equal(login.status, 200);
    const { accessToken } = await login.json();
    const headers = {
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
      'x-request-id': ctx.requestId,
      'user-agent': 'Firefox/123 Bearer private',
    };
    const list = (params = '') =>
      fetch(url + '/admin/audit-logs?actor=' + actor.id + params, { headers });
    await t.test(
      'authenticated login and HTTP write, sanitized headers',
      async () => {
        assert.equal(
          await db.adminAuditLog.count({
            where: { actorAdminId: actor.id, action: 'login' },
          }),
          1,
        );
        const resp = await fetch(url + '/admin/companies', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: 'شرکت ' + randomUUID(),
            logoUrl: 'https://example.test/?token=private',
          }),
        });
        assert.equal(resp.status, 201);
        const { id } = await resp.json();
        const entry = await db.adminAuditLog.findFirstOrThrow({
          where: { entityId: id },
        });
        assert.equal(entry.actorAdminId, actor.id);
        assert.equal(entry.requestId, ctx.requestId);
        assert.equal(entry.userAgent, 'Firefox');
        assert.doesNotMatch(JSON.stringify(entry), /private|token|logoUrl/);
      },
    );
    await t.test(
      'only successful SMS tests create an event with no phone',
      async () => {
        for (const phone of ['09123456780', '09123456781']) {
          const response = await fetch(url + '/admin/settings/test-sms', {
            method: 'POST',
            headers,
            body: JSON.stringify({ phone }),
          });
          assert.equal(response.status, 200);
        }
        const entries = await db.adminAuditLog.findMany({
          where: { actorAdminId: actor.id, entityType: 'TestSms' },
        });
        assert.equal(entries.length, 1);
        assert.doesNotMatch(JSON.stringify(entries), /0912345678/);
      },
    );
    await t.test(
      'create, update, delete including batch and interactive transactions',
      async () => {
        const target = await run(() =>
          db.admin.create({ data: { ...seed, username: randomUUID() } }),
        );
        await run(() =>
          db.$transaction((tx) =>
            tx.admin.update({
              where: { id: target.id },
              data: { name: 'نام تازه', permissions: ['companies:read'] },
            }),
          ),
        );
        await run(() =>
          db.$transaction([db.admin.delete({ where: { id: target.id } })]),
        );
        const entries = await db.adminAuditLog.findMany({
          where: { entityId: target.id },
        });
        assert.deepEqual(entries.map((row) => row.operation).sort(), [
          'CREATE',
          'DELETE',
          'UPDATE',
        ]);
        assert.doesNotMatch(
          JSON.stringify(entries),
          /password|hash|token|otp|username/i,
        );
        const updated = entries.find((row) => row.operation === 'UPDATE');
        assert.equal((updated?.before as { name: string }).name, seed.name);
        assert.equal((updated?.after as { name: string }).name, 'نام تازه');
      },
    );
    await t.test(
      'rollback, concurrent non-admin writes and append-only history',
      async () => {
        const id = randomUUID();
        await assert.rejects(
          run(() =>
            db.$transaction(async (tx) => {
              await tx.company.create({ data: { id, name: id } });
              assert.equal(
                await tx.adminAuditLog.count({ where: { entityId: id } }),
                1,
              );
              throw new Error('rollback');
            }),
          ),
          /rollback/,
        );
        const plain = await db.company.create({ data: { id, name: id } });
        const worker = { ...actor, id: randomUUID() };
        await Promise.all([
          db.company.update({ where: { id }, data: { isActive: false } }),
          auditScope.run(auditContext(worker, 'create'), async () =>
            db.company.create({ data: { name: worker.id } }),
          ),
        ]);
        assert.equal(
          await db.adminAuditLog.count({ where: { entityId: plain.id } }),
          0,
        );
        assert.equal(
          await db.adminAuditLog.count({ where: { actorAdminId: worker.id } }),
          1,
        );
        await assert.rejects(
          db.adminAuditLog.deleteMany({ where: { requestId: ctx.requestId } }),
          /append-only/,
        );
        await assert.rejects(
          db.adminAuditLog.updateMany({
            where: { requestId: ctx.requestId },
            data: { actorName: 'تغییر' },
          }),
          /append-only/,
        );
      },
    );
    await t.test('soft deletion and no employee secrets', async () => {
      const employee = await db.employee.create({
        data: {
          firstName: 'نام',
          lastName: 'آزمون',
          companyId: (await db.company.create({ data: { name: randomUUID() } }))
            .id,
          personnelCode: randomUUID(),
          nationalCode: '0012345678',
          organizationalRank: 'EMPLOYEE',
          passwordHash: seed.passwordHash,
        },
      });
      await run(() =>
        db.employee.update({
          where: { id: employee.id },
          data: { deletedAt: new Date(), isActive: false },
        }),
      );
      const log = await db.adminAuditLog.findFirstOrThrow({
        where: { entityId: employee.id },
      });
      assert.equal(log.operation, 'DELETE');
      assert.doesNotMatch(
        JSON.stringify(log),
        /nationalCode|0012345678|passwordHash|personnelCode/,
      );
    });
    await t.test(
      'paging, combined filters, validation and live role revocation',
      async () => {
        const first = await (await list('&pageSize=1')).json();
        const next = await (await list('&pageSize=1&page=2')).json();
        assert.equal(first.items.length, 1);
        assert.notEqual(first.items[0].id, next.items[0].id);
        const match = await (
          await list(
            '&entityType=Company&operation=CREATE&from=2020-01-01&q=' +
              ctx.requestId,
          )
        ).json();
        assert.equal(match.total, 1);
        assert.equal((await (await list('&to=2020-01-01')).json()).total, 0);
        assert.equal((await list('&pageSize=101')).status, 400);
        for (const role of ['ADMIN', 'VIEWER'] as const) {
          await db.admin.update({
            where: { id: actor.id },
            data: { role, name: 'جدید' },
          });
          assert.equal((await list()).status, 403);
        }
        await db.admin.delete({ where: { id: actor.id } });
        assert.equal(
          (
            await db.adminAuditLog.findFirstOrThrow({
              where: { actorAdminId: actor.id },
            })
          ).actorName,
          seed.name,
        );
      },
    );
  },
);
