import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UnprocessableEntityException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import * as bcrypt from 'bcrypt';
import {
  AuthService,
  OTP_IDENTITY_MISMATCH,
} from '../src/app/auth/auth.service';
import { RequestOtpDto } from '../src/app/auth/dto/login.dto';

type Row = Record<string, any>;
type EmployeeFixture = Row & { otp: { codeHash: string } | null };

process.env.OTP_SECRET ||= 'test-only-otp-secret';

const NATIONAL = '0012345678';
const PHONE = '09120000001';

/** فیلتر Prisma را مثل دیتابیس اعمال می‌کند (deletedAt/isActive/company.isActive) */
function matches(row: Row, where: Row, companies: Map<string, Row>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'company') {
      return matches(companies.get(row.companyId)!, cond, companies);
    }
    return row[key] === cond;
  });
}

function setup(
  employees: Partial<Row>[],
  companies: Row[] = [{ id: 'c1', isActive: true }],
  smsFails = false,
) {
  const companyMap = new Map(companies.map((c) => [c.id, c]));
  const rows = employees.map<EmployeeFixture>((e, i) => ({
    id: `e${i}`,
    nationalCode: NATIONAL,
    phone: PHONE,
    isActive: true,
    deletedAt: null,
    companyId: 'c1',
    createdAt: new Date(2026, 0, i + 1),
    passwordHash: null,
    otp: null,
    ...e,
  }));
  const sent: [string, string][] = [];
  const prisma: any = {
    employee: {
      findFirst: async ({ where }: any) => {
        const row = rows.find((r) => matches(r, where, companyMap));
        return row ? { ...row, company: companyMap.get(row.companyId) } : null;
      },
    },
    otpDailyCount: {
      upsert: async () => ({ count: 1 }),
      update: async () => ({}),
      deleteMany: async () => ({ count: 0 }),
    },
    employeeOtp: {
      upsert: async ({ where, create, update }: any) => {
        const row = rows.find((r) => r.id === where.employeeId)!;
        row.otp = row.otp
          ? { ...row.otp, ...update }
          : { ...create, attempts: 0 };
        return row.otp;
      },
    },
  };
  const sms: any = {
    sendOtp: async (phone: string, code: string) => {
      if (smsFails) throw new Error('sms.ir 503');
      sent.push([phone, code]);
    },
    sendLoginNotice: () => undefined,
  };
  const auth = new AuthService(
    prisma,
    { signAsync: async () => 't' } as any,
    sms,
  );
  return { auth, rows, sent };
}

async function mismatch(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof UnprocessableEntityException, String(error));
    return error.getResponse();
  }
  assert.fail('expected 422 mismatch');
}

test('match → SMS sent and the client moves to the code step', async () => {
  const { auth, rows, sent } = setup([{}]);
  const result = await auth.requestOtp(NATIONAL, PHONE);
  assert.equal(result.sent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], PHONE);
  assert.ok(rows[0].otp?.codeHash);
});

test('every kind of mismatch → identical 422, no SMS, no OTP row, no detail leaked', async () => {
  const scenarios: [string, Partial<Row>[], Row[], string, string][] = [
    ['wrong phone', [{}], undefined as any, NATIONAL, '09120000002'],
    ['wrong national code', [{}], undefined as any, '0012345679', PHONE],
    [
      'both belong to different people',
      [{}, { nationalCode: '1111111111', phone: '09120000009' }],
      undefined as any,
      NATIONAL,
      '09120000009',
    ],
    [
      'inactive employee',
      [{ isActive: false }],
      undefined as any,
      NATIONAL,
      PHONE,
    ],
    [
      'deleted employee',
      [{ deletedAt: new Date() }],
      undefined as any,
      NATIONAL,
      PHONE,
    ],
    [
      'inactive company',
      [{}],
      [{ id: 'c1', isActive: false }],
      NATIONAL,
      PHONE,
    ],
    ['no record at all', [], undefined as any, NATIONAL, PHONE],
  ];
  const bodies: string[] = [];
  for (const [name, employees, companies, national, phone] of scenarios) {
    const { auth, rows, sent } = setup(employees, companies);
    const body = await mismatch(auth.requestOtp(national, phone));
    assert.equal(sent.length, 0, name);
    assert.ok(
      rows.every((r) => r.otp === null),
      name,
    );
    bodies.push(JSON.stringify(body));
  }
  // پاسخ کاملاً یکسان: نه فیلد مقصر، نه وضعیت حساب/شرکت
  assert.equal(new Set(bodies).size, 1);
  const body = JSON.parse(bodies[0]);
  assert.deepEqual(body, { ...OTP_IDENTITY_MISMATCH });
  assert.equal(
    body.message,
    'شماره موبایل و کد ملی با اطلاعات ثبت‌شده مطابقت ندارند. لطفاً با پشتیبانی تماس بگیرید.',
  );
  assert.equal(body.supportPhone, '09131786770');
  for (const leak of ['غیرفعال', 'حذف', 'شرکت', NATIONAL, PHONE]) {
    assert.ok(!bodies[0].includes(leak), leak);
  }
});

test('resend cooldown is kept for a match (no second SMS within 60s)', async () => {
  const { auth, sent } = setup([{}]);
  await auth.requestOtp(NATIONAL, PHONE);
  const again = await auth.requestOtp(NATIONAL, PHONE);
  assert.equal(again.sent, false);
  assert.match(String((again as any).message), /همان کد قبلی/);
  assert.equal(sent.length, 1);
});

test('SMS provider failure is NOT reported as a mismatch', async () => {
  const { auth, rows } = setup([{}], undefined, true);
  await assert.rejects(auth.requestOtp(NATIONAL, PHONE), (error: unknown) => {
    assert.ok(!(error instanceof UnprocessableEntityException));
    return true;
  });
  assert.equal(rows[0].otp, null);
});

test('database failure is NOT reported as a mismatch', async () => {
  const { auth } = setup([{}]);
  (auth as any).prisma.employee.findFirst = async () => {
    throw new Error('connection reset');
  };
  await assert.rejects(auth.requestOtp(NATIONAL, PHONE), (error: unknown) => {
    assert.ok(!(error instanceof UnprocessableEntityException));
    return true;
  });
});

test('Persian/Arabic digits are normalized server-side before matching', async () => {
  for (const [national, phone] of [
    ['۰۰۱۲۳۴۵۶۷۸', '۰۹۱۲۰۰۰۰۰۰۱'],
    ['٠٠١٢٣٤٥٦٧٨', '٠٩١٢٠٠٠٠٠٠١'],
    [' 0012345678 ', '0912000000۱'],
  ]) {
    const dto = plainToInstance(RequestOtpDto, {
      nationalCode: national,
      phone,
    });
    assert.deepEqual(await validate(dto), []);
    assert.equal(dto.nationalCode, NATIONAL);
    assert.equal(dto.phone, PHONE);
    const { auth, sent } = setup([{}]);
    await auth.requestOtp(dto.nationalCode, dto.phone);
    assert.equal(sent.length, 1);
  }
  const bad = plainToInstance(RequestOtpDto, {
    nationalCode: '۱۲۳',
    phone: PHONE,
  });
  assert.equal((await validate(bad)).length, 1);
});

test('password login is unchanged', async () => {
  const hash = await bcrypt.hash('secret12', 4);
  const { auth } = setup([{ passwordHash: hash }]);
  (auth as any).startSession = async () => 'token';
  const ok = await auth.login(PHONE, 'secret12');
  assert.equal(ok.accessToken, 'token');
  await assert.rejects(auth.login(PHONE, 'wrong-pass'), /رمز عبور نادرست/);
});
