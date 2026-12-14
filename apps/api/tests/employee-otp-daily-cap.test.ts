import 'reflect-metadata';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { HttpException } from '@nestjs/common';
import {
  AuthService,
  OTP_DAILY_LIMIT,
  OTP_DAILY_LIMIT_ERROR,
  tehranDay,
} from '../src/app/auth/auth.service';

process.env.OTP_SECRET ||= 'test-only-otp-secret';

const NATIONAL = '0012345678';
const PHONE = '09120000001';
afterEach(() => mock.timers.reset());

/** ساعت ساختگی: هم Date.now و هم new Date() از آن می‌خوانند */
function setClock(iso: string) {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
}

function setup(opts: { smsFails?: () => boolean } = {}) {
  const employee: Record<string, any> = {
    id: 'e1',
    nationalCode: NATIONAL,
    phone: PHONE,
    isActive: true,
    deletedAt: null,
    companyId: 'c1',
    otp: null,
  };
  const counts = new Map<string, Record<string, any>>();
  const k = (w: any) => `${w.nationalCode}|${w.phone}|${w.day}`;
  const sent: string[] = [];
  const prisma: any = {
    employee: {
      findFirst: async ({ where }: any) =>
        where.nationalCode === employee.nationalCode &&
        where.phone === employee.phone
          ? { ...employee }
          : null,
    },
    otpDailyCount: {
      upsert: async ({ where, create, update }: any) => {
        const key = k(where.nationalCode_phone_day);
        const row = counts.get(key);
        if (!row) {
          counts.set(key, { ...create });
        } else {
          row.count += update.count.increment;
        }
        return counts.get(key);
      },
      update: async ({ where, data }: any) => {
        const row = counts.get(k(where.nationalCode_phone_day))!;
        row.count -= data.count.decrement;
        return row;
      },
      deleteMany: async ({ where }: any) => {
        for (const [key, row] of counts) {
          if (row.day < where.day.lt) counts.delete(key);
        }
        return { count: 0 };
      },
    },
    employeeOtp: {
      upsert: async ({ create, update }: any) => {
        employee.otp = employee.otp
          ? { ...employee.otp, ...update }
          : { ...create, attempts: 0 };
        return employee.otp;
      },
    },
  };
  const sms: any = {
    sendOtp: async (phone: string) => {
      if (opts.smsFails?.()) throw new Error('sms.ir 503');
      sent.push(phone);
    },
  };
  const auth = new AuthService(prisma, {} as any, sms);
  /** پایان cooldown شصت‌ثانیه‌ای برای ارسال بعدی */
  const skipCooldown = () => {
    if (employee.otp) employee.otp.sentAt = new Date(0);
  };
  return { auth, counts, sent, skipCooldown };
}

async function limited(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof HttpException, String(error));
    assert.equal(error.getStatus(), 429);
    return error.getResponse();
  }
  assert.fail('expected 429 daily limit');
}

test('10 codes per day go out; the 11th gets the fixed 429 message and no SMS', async () => {
  setClock('2026-12-14T08:00:00Z');
  const { auth, sent, skipCooldown } = setup();
  for (let i = 0; i < OTP_DAILY_LIMIT; i++) {
    skipCooldown();
    const r = await auth.requestOtp(NATIONAL, PHONE);
    assert.equal(r.sent, true, `send #${i + 1}`);
  }
  assert.equal(sent.length, 10);
  skipCooldown();
  const body: any = await limited(auth.requestOtp(NATIONAL, PHONE));
  assert.deepEqual(body, OTP_DAILY_LIMIT_ERROR);
  assert.equal(
    body.message,
    'به سقف روزانهٔ ارسال کد رسیده‌اید. لطفاً فردا دوباره تلاش کنید یا با پشتیبانی تماس بگیرید.',
  );
  assert.equal(body.supportPhone, '09131786770');
  assert.equal(sent.length, 10);
});

test('cooldown still applies and a cooldown answer is not counted', async () => {
  setClock('2026-12-14T08:00:00Z');
  const { auth, counts, sent } = setup();
  await auth.requestOtp(NATIONAL, PHONE);
  for (let i = 0; i < 20; i++) {
    const r = await auth.requestOtp(NATIONAL, PHONE);
    assert.equal(r.sent, false);
  }
  assert.equal(sent.length, 1);
  assert.equal([...counts.values()][0].count, 1);
});

test('the day is the Tehran calendar day: 20:29 UTC and 20:31 UTC are different days', async () => {
  // 20:30 UTC = 00:00 تهران (+03:30)
  assert.equal(tehranDay(new Date('2026-12-14T20:29:00Z')), '2026-12-14');
  assert.equal(tehranDay(new Date('2026-12-14T20:31:00Z')), '2026-12-15');

  setClock('2026-12-14T20:00:00Z'); // 23:30 تهران
  const { auth, skipCooldown } = setup();
  for (let i = 0; i < OTP_DAILY_LIMIT; i++) {
    skipCooldown();
    await auth.requestOtp(NATIONAL, PHONE);
  }
  skipCooldown();
  await limited(auth.requestOtp(NATIONAL, PHONE));

  setClock('2026-12-14T20:31:00Z'); // 00:01 تهران، هنوز ۱۴ دسامبر در UTC
  skipCooldown();
  const r = await auth.requestOtp(NATIONAL, PHONE);
  assert.equal(r.sent, true);
});

test('old days are cleaned up when a new day starts', async () => {
  setClock('2026-12-13T08:00:00Z');
  const { auth, counts, skipCooldown } = setup();
  await auth.requestOtp(NATIONAL, PHONE);
  setClock('2026-12-14T08:00:00Z');
  skipCooldown();
  await auth.requestOtp(NATIONAL, PHONE);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(
    [...counts.values()].map((c) => c.day),
    ['2026-12-14'],
  );
});

test('a failed SMS does not use up the daily quota', async () => {
  setClock('2026-12-14T08:00:00Z');
  let fail = true;
  const { auth, counts, sent, skipCooldown } = setup({ smsFails: () => fail });
  for (let i = 0; i < 15; i++) {
    await assert.rejects(auth.requestOtp(NATIONAL, PHONE), /sms\.ir 503/);
  }
  assert.equal([...counts.values()][0].count, 0);
  fail = false;
  for (let i = 0; i < OTP_DAILY_LIMIT; i++) {
    skipCooldown();
    await auth.requestOtp(NATIONAL, PHONE);
  }
  assert.equal(sent.length, 10);
});

test('the cap is per (national code, phone) pair', async () => {
  setClock('2026-12-14T08:00:00Z');
  const { auth, counts, skipCooldown } = setup();
  for (let i = 0; i < OTP_DAILY_LIMIT; i++) {
    skipCooldown();
    await auth.requestOtp(NATIONAL, PHONE);
  }
  // جفت دیگر شمارندهٔ خودش را دارد (کلید جدا در جدول)
  assert.equal(counts.size, 1);
  assert.ok(counts.has(`${NATIONAL}|${PHONE}|2026-12-14`));
});
