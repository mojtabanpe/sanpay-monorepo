import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AdminSettingsController } from '../src/app/admin/admin.controller';
import { AdminJwtGuard } from '../src/app/admin/admin-jwt.guard';
import { TestSmsDto } from '../src/app/admin/dto/admin.dto';
import { REQUIRED_ROLES, WRITE_ROLES } from '../src/app/admin/roles.decorator';
import { SmsService } from '../src/app/auth/sms.service';
import { PrismaService } from '../src/app/prisma/prisma.service';

async function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>,
) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function makeHttpContext(headers: Record<string, string>, handler: unknown) {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers, method: 'POST' }),
    }),
    getHandler: () => handler,
    getClass: () => AdminSettingsController,
  } as unknown as ExecutionContext;
}

test('AdminSettingsController is protected by AdminJwtGuard and WRITE_ROLES (401 without token, 403 for VIEWER)', async () => {
  const guards = Reflect.getMetadata(GUARDS_METADATA, AdminSettingsController);
  assert.ok(Array.isArray(guards) && guards.includes(AdminJwtGuard));
  const roles = Reflect.getMetadata(REQUIRED_ROLES, AdminSettingsController);
  assert.deepEqual(roles, WRITE_ROLES);

  const jwt = {
    verifyAsync: async () => ({ sub: 'adm-1', role: 'admin', scope: 'VIEWER' }),
  } as unknown as JwtService;
  const prisma = {
    admin: {
      findUnique: async () => ({
        id: 'adm-1',
        role: 'VIEWER',
        isActive: true,
        permissions: [],
      }),
    },
  } as unknown as PrismaService;

  const guard = new AdminJwtGuard(jwt, new Reflector(), prisma);

  await assert.rejects(
    () =>
      guard.canActivate(
        makeHttpContext({}, AdminSettingsController.prototype.testSms),
      ),
    UnauthorizedException,
  );

  await assert.rejects(
    () =>
      guard.canActivate(
        makeHttpContext(
          { authorization: 'Bearer valid-viewer-token' },
          AdminSettingsController.prototype.testSms,
        ),
      ),
    ForbiddenException,
  );
});

test('POST /api/admin/settings/test-sms rejects invalid Iranian mobile numbers with 400', async () => {
  const controller = new AdminSettingsController(new SmsService());

  for (const invalid of ['', '12345', '08123456789', '0912345678', '091234567890', '+989123456789']) {
    const dto = plainToInstance(TestSmsDto, { phone: invalid });
    const errors = await validate(dto);
    assert.ok(errors.length > 0, `expected DTO validation error for "${invalid}"`);

    assert.throws(
      () => controller.testSms(dto),
      BadRequestException,
      `expected BadRequestException for "${invalid}"`,
    );
  }

  const validDto = plainToInstance(TestSmsDto, { phone: '09123456789' });
  const validErrors = await validate(validDto);
  assert.equal(validErrors.length, 0);
});

test('test-sms in SMS_MODE=console returns 200-style ok result without calling fetch', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('fetch must not be called in console mode');
  }) as unknown as typeof fetch;

  try {
    await withEnv(
      { SMS_MODE: 'console', SMSIR_LINE_NUMBER: undefined },
      async () => {
        const controller = new AdminSettingsController(new SmsService());
        const res = await controller.testSms({ phone: '09123456789' });
        assert.equal(fetchCalled, false);
        assert.deepEqual(res, {
          ok: true,
          mode: 'console',
          lineNumber: 1000910100,
          message: 'در حالت آزمایشی فقط در لاگ ثبت شد',
        });
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('test-sms in smsir mode sends bulk request with brand and line 1000910100 and returns provider status without leaking API key', async () => {
  const originalFetch = globalThis.fetch;
  const secretKey = 'super-secret-smsir-key-xyz';
  let capturedUrl = '';
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> = {};

  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    capturedUrl = String(url);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    capturedBody = JSON.parse(String(init?.body ?? '{}'));
    return new Response(
      JSON.stringify({ status: 1, message: 'موفق', data: { packId: 'p1' } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  try {
    await withEnv(
      {
        SMS_MODE: 'smsir',
        SMSIR_API_KEY: secretKey,
        SMSIR_LINE_NUMBER: undefined,
      },
      async () => {
        const controller = new AdminSettingsController(new SmsService());
        const res = await controller.testSms({ phone: '09123456789' });
        assert.equal(capturedUrl, 'https://api.sms.ir/v1/send/bulk');
        assert.equal(capturedHeaders['X-API-KEY'], secretKey);
        assert.equal(capturedBody['lineNumber'], 1000910100);
        assert.deepEqual(capturedBody['mobiles'], ['09123456789']);
        assert.equal(
          capturedBody['messageText'],
          'سامانه صنعت پی\nپیامک آزمایشی سامانه اطلاع‌رسانی با موفقیت ارسال شد.\nجهان صنعت پویا\nلغو 11',
        );

        assert.equal(res.ok, true);
        assert.equal(res.mode, 'smsir');
        assert.equal(res.lineNumber, 1000910100);
        assert.equal(res.providerStatus, 1);
        assert.equal(res.providerMessage, 'موفق');
        assert.equal(res.httpStatus, 200);
        assert.equal(JSON.stringify(res).includes(secretKey), false);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('test-sms in smsir mode returns provider error details and redacts API key', async () => {
  const originalFetch = globalThis.fetch;
  const secretKey = 'super-secret-smsir-key-999';

  globalThis.fetch = (async () => {
    return new Response(
      JSON.stringify({
        status: 104,
        message: `شماره خط نامعتبر است (${secretKey})`,
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  try {
    await withEnv(
      {
        SMS_MODE: 'smsir',
        SMSIR_API_KEY: secretKey,
        SMSIR_LINE_NUMBER: '1000910100',
      },
      async () => {
        const controller = new AdminSettingsController(new SmsService());
        const res = await controller.testSms({ phone: '09123456789' });
        assert.equal(res.ok, false);
        assert.equal(res.mode, 'smsir');
        assert.equal(res.lineNumber, 1000910100);
        assert.equal(res.providerStatus, 104);
        assert.equal(res.httpStatus, 400);
        assert.match(res.providerMessage ?? '', /شماره خط نامعتبر است/);
        assert.equal(JSON.stringify(res).includes(secretKey), false);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('test-sms in smsir mode handles missing API key and network failures cleanly', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('connect ETIMEDOUT');
  }) as unknown as typeof fetch;

  try {
    await withEnv({ SMS_MODE: 'smsir', SMSIR_API_KEY: '' }, async () => {
      const controller = new AdminSettingsController(new SmsService());
      const res = await controller.testSms({ phone: '09123456789' });
      assert.equal(fetchCalled, false);
      assert.equal(res.ok, false);
      assert.equal(res.mode, 'smsir');
      assert.equal(res.lineNumber, 1000910100);
    });

    await withEnv(
      { SMS_MODE: 'smsir', SMSIR_API_KEY: 'key-network-err' },
      async () => {
        const controller = new AdminSettingsController(new SmsService());
        const res = await controller.testSms({ phone: '09123456789' });
        assert.equal(fetchCalled, true);
        assert.equal(res.ok, false);
        assert.equal(res.mode, 'smsir');
        assert.match(res.providerMessage ?? '', /ETIMEDOUT/);
        assert.equal(JSON.stringify(res).includes('key-network-err'), false);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
