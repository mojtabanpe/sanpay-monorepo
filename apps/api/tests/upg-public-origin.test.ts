import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { Request } from 'express';
import { GatewayRegistry } from '../src/app/upg/gateways/gateway.registry';
import {
  canonicalEmployeeHost,
  defaultUpgPublicUrl,
  employeeHostAllowlist,
  employeePublicOriginFromRequest,
  isAllowedUpgCallbackUrl,
  normalizeEmployeePublicOrigin,
  publicUrlForIntent,
} from '../src/app/upg/employee-public-url';
import { UpgService } from '../src/app/upg/upg.service';

const ENV_KEYS = ['EMPLOYEE_HOSTS', 'UPG_PUBLIC_URL', 'UPG_GATEWAYS', 'NODE_ENV'];
const savedEnv: Record<string, string | undefined> = {};

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  for (const key of ENV_KEYS) delete savedEnv[key];
});

function setEnv(key: string, value: string | undefined): void {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function fakeRequest(headers: Record<string, string>): Request {
  return { headers } as unknown as Request;
}

test('employeePublicOriginFromRequest accepts only allowlisted Host headers', () => {
  setEnv('EMPLOYEE_HOSTS', 'sanpayco.com sanpai.ir uat.sanpai.ir');
  assert.equal(
    employeePublicOriginFromRequest(
      fakeRequest({ host: 'sanpayco.com', 'x-forwarded-proto': 'https' }),
    ),
    'https://sanpayco.com',
  );
  assert.equal(
    employeePublicOriginFromRequest(fakeRequest({ host: 'sanpai.ir' })),
    'https://sanpai.ir',
  );
  assert.equal(
    employeePublicOriginFromRequest(
      fakeRequest({
        host: 'evil.example',
        'x-forwarded-host': 'sanpai.ir',
        'x-forwarded-proto': 'https',
      }),
    ),
    null,
  );
  assert.equal(
    employeePublicOriginFromRequest(
      fakeRequest({ host: 'evil.example', 'x-forwarded-proto': 'https' }),
    ),
    null,
  );
  assert.equal(
    employeePublicOriginFromRequest(
      fakeRequest({ origin: 'https://sanpai.ir' }),
    ),
    null,
  );
});

test('publicUrlForIntent prefers stored origin over UPG_PUBLIC_URL default', () => {
  setEnv('UPG_PUBLIC_URL', 'https://sanpai.ir');
  setEnv('EMPLOYEE_HOSTS', 'sanpayco.com sanpai.ir');
  assert.equal(
    publicUrlForIntent({ publicOrigin: 'https://sanpayco.com' }),
    'https://sanpayco.com',
  );
  assert.equal(publicUrlForIntent({ publicOrigin: null }), 'https://sanpai.ir');
  assert.equal(
    publicUrlForIntent({ publicOrigin: 'https://not-allowed.test' }),
    'https://sanpai.ir',
  );
});

test('isAllowedUpgCallbackUrl allows both production employee domains', () => {
  setEnv('EMPLOYEE_HOSTS', 'sanpayco.com sanpai.ir');
  assert.ok(
    isAllowedUpgCallbackUrl('https://sanpayco.com/api/upg/callback/toman'),
  );
  assert.ok(isAllowedUpgCallbackUrl('https://sanpai.ir/api/upg/callback/toman'));
  assert.equal(
    isAllowedUpgCallbackUrl('https://sanpai.ir/evil/upg/callback/toman'),
    false,
  );
});

test('normalizeEmployeePublicOrigin rejects path and query in user-supplied URL', () => {
  setEnv('EMPLOYEE_HOSTS', 'sanpai.ir');
  assert.equal(
    normalizeEmployeePublicOrigin('https://sanpai.ir/foo'),
    null,
  );
  assert.equal(normalizeEmployeePublicOrigin('https://sanpai.ir'), 'https://sanpai.ir');
});

test('handleCallback redirects to the intent public origin after failed mock payment', async () => {
  setEnv('UPG_PUBLIC_URL', 'https://sanpai.ir');
  setEnv('UPG_GATEWAYS', 'mock');
  setEnv('NODE_ENV', 'test');
  setEnv('EMPLOYEE_HOSTS', 'sanpayco.com sanpai.ir');

  const payment = {
    id: 'pay-1',
    intentId: 'intent-1',
    gateway: 'mock',
    trackerId: 'trk-1',
    ref: 'ref-1',
    status: 'REDIRECTED' as const,
    amount: 5000n,
    employeeId: 'emp-1',
    createdAt: new Date(),
  };

  const prisma = {
    gatewayPayment: {
      findUnique: async () => payment,
      updateMany: async () => ({ count: 1 }),
      findFirst: async () => ({ id: payment.id }),
    },
    paymentIntent: {
      findUnique: async () => ({ publicOrigin: 'https://sanpayco.com' }),
      findUniqueOrThrow: async () => ({
        id: payment.intentId,
        employeeId: payment.employeeId,
        status: 'AWAITING_GATEWAY',
        amount: 5000n,
        gatewayAmount: 5000n,
        plan: [],
        purpose: 'HOTEL',
        title: 'تست',
        allowedAllocationIds: [],
      }),
      updateMany: async () => ({ count: 1 }),
    },
  };

  const service = new UpgService(prisma as never, new GatewayRegistry());
  const redirect = await service.handleCallback('mock', {
    tracker_id: payment.trackerId,
    uuid: payment.ref,
    status: 'failed',
  });
  assert.equal(redirect, 'https://sanpayco.com/upg/intent-1/result');
});

test('defaultUpgPublicUrl strips trailing slashes', () => {
  setEnv('UPG_PUBLIC_URL', 'https://sanpai.ir/');
  assert.equal(defaultUpgPublicUrl(), 'https://sanpai.ir');
});

test('production allowlist defaults match dual-domain production', () => {
  setEnv('NODE_ENV', 'production');
  delete process.env.EMPLOYEE_HOSTS;
  const hosts = employeeHostAllowlist();
  assert.ok(hosts.has('sanpayco.com'));
  assert.ok(hosts.has('sanpai.ir'));
});

test('ignores spoofed X-Forwarded-Proto and forces https off localhost', () => {
  setEnv('EMPLOYEE_HOSTS', 'sanpai.ir');
  assert.equal(
    employeePublicOriginFromRequest(
      fakeRequest({ host: 'sanpai.ir', 'x-forwarded-proto': 'http' }),
    ),
    'https://sanpai.ir',
  );
});

test('www host maps to apex origin registered with Toman', () => {
  setEnv('EMPLOYEE_HOSTS', 'www.sanpayco.com sanpayco.com');
  assert.equal(
    employeePublicOriginFromRequest(fakeRequest({ host: 'www.sanpayco.com' })),
    'https://sanpayco.com',
  );
  assert.equal(canonicalEmployeeHost('www.sanpai.ir'), 'sanpai.ir');
  assert.equal(
    normalizeEmployeePublicOrigin('https://www.sanpayco.com'),
    'https://sanpayco.com',
  );
  assert.ok(
    isAllowedUpgCallbackUrl('https://sanpayco.com/api/upg/callback/toman'),
  );
});

test('staging EMPLOYEE_HOSTS isolates from production apex domains', () => {
  setEnv('NODE_ENV', 'production');
  setEnv('EMPLOYEE_HOSTS', 'uat.sanpai.ir');
  setEnv('UPG_PUBLIC_URL', 'https://uat.sanpai.ir');
  const hosts = employeeHostAllowlist();
  assert.ok(hosts.has('uat.sanpai.ir'));
  assert.equal(hosts.has('sanpayco.com'), false);
  assert.equal(
    employeePublicOriginFromRequest(fakeRequest({ host: 'uat.sanpai.ir' })),
    'https://uat.sanpai.ir',
  );
  assert.equal(
    employeePublicOriginFromRequest(fakeRequest({ host: 'sanpai.ir' })),
    null,
  );
  assert.equal(
    publicUrlForIntent({ publicOrigin: 'https://uat.sanpai.ir' }),
    'https://uat.sanpai.ir',
  );
});