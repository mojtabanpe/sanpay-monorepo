import { AvatarService } from '../avatars/avatar.service';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { EmployeeProfile, EmployeeSessionView } from '@sanpay/models';
import * as bcrypt from 'bcrypt';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { SmsService } from './sms.service';
import { deviceLabel, SessionInfo, SESSION_TTL_SECONDS } from './session-info';

export interface JwtPayload {
  sid: string;
  exp?: number;
  sub: string;
  nationalCode: string;
  authMethod: 'OTP' | 'PASSWORD';
  requiresPasswordSetup: boolean;
}

const OTP_EXPIRY_SECONDS = 120;
const OTP_RESEND_SECONDS = 60;
const MAX_OTP_ATTEMPTS = 5;

/** پاسخ یکسان برای هر عدم تطابق — بدون افشای اینکه کدام فیلد یا وضعیت حساب مشکل دارد */
export const OTP_IDENTITY_MISMATCH = {
  statusCode: 422,
  code: 'OTP_IDENTITY_MISMATCH',
  message:
    'شماره موبایل و کد ملی با اطلاعات ثبت‌شده مطابقت ندارند. لطفاً با پشتیبانی تماس بگیرید.',
  supportPhone: '09131786770',
  supportHours: '۸ تا ۲۱',
} as const;

/** سقف ارسال کد ورود در یک روز تقویمی تهران به ازای هر جفت کد ملی + موبایل */
export const OTP_DAILY_LIMIT = 10;

export const OTP_DAILY_LIMIT_ERROR = {
  statusCode: 429,
  code: 'OTP_DAILY_LIMIT',
  message:
    'به سقف روزانهٔ ارسال کد رسیده‌اید. لطفاً فردا دوباره تلاش کنید یا با پشتیبانی تماس بگیرید.',
  supportPhone: '09131786770',
  supportHours: '۸ تا ۲۱',
} as const;

/** کلید روز به وقت تهران (YYYY-MM-DD)؛ نیمه‌شب تهران مرز روز است، نه UTC. */
export function tehranDay(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly sms: SmsService,
  ) {}

  async login(phone: string, password: string, info?: SessionInfo) {
    const employee = await this.prisma.employee.findFirst({
      where: {
        phone,
        deletedAt: null,
        isActive: true,
        company: { isActive: true },
      },
      include: { company: true },
    });
    if (
      !employee?.passwordHash ||
      !(await bcrypt.compare(password, employee.passwordHash))
    ) {
      throw new UnauthorizedException('شماره موبایل یا رمز عبور نادرست است');
    }

    const payload: JwtPayload = {
      sid: randomUUID(),
      sub: employee.id,
      nationalCode: employee.nationalCode,
      authMethod: 'PASSWORD',
      requiresPasswordSetup: false,
    };

    const accessToken = await this.startSession(payload, info);
    this.sms.sendLoginNotice(phone, new Date());
    return {
      accessToken,
      employee: this.toProfile(employee),
      requiresPasswordSetup: false,
    };
  }

  async requestOtp(nationalCode: string, phone: string) {
    const result = {
      sent: true,
      expiresInSeconds: OTP_EXPIRY_SECONDS,
      retryAfterSeconds: OTP_RESEND_SECONDS,
    };
    const employee = await this.prisma.employee.findFirst({
      where: {
        deletedAt: null,
        nationalCode,
        phone,
        isActive: true,
        company: { isActive: true },
      },
      include: { otp: true },
      orderBy: { createdAt: 'asc' },
    });

    // فقط کارمند فعالِ شرکت فعال با همین کد ملی و موبایل به مرحلهٔ کد می‌رود؛
    // بقیه (مغایرت، غیرفعال، حذف‌شده، شرکت غیرفعال) پاسخ یکسان می‌گیرند و پیامکی نمی‌رود.
    if (!employee) {
      this.logger.debug('OTP refused: no active employee/company match');
      throw new UnprocessableEntityException(OTP_IDENTITY_MISMATCH);
    }

    if (
      employee.otp &&
      employee.otp.sentAt.getTime() + OTP_RESEND_SECONDS * 1000 > Date.now()
    ) {
      this.logger.debug('OTP skipped: the 60-second resend cooldown is active');
      return {
        ...result,
        sent: false,
        message: 'همان کد قبلی هنوز معتبر است؛ می‌توانید آن را وارد کنید',
      };
    }

    // شمارش سمت سرور و اتمیک (upsert + increment)؛ cooldown بالا پیامکی نمی‌فرستد و شمرده نمی‌شود
    const now = new Date();
    const key = { nationalCode, phone, day: tehranDay(now) };
    const { count } = await this.prisma.otpDailyCount.upsert({
      where: { nationalCode_phone_day: key },
      create: { ...key, count: 1 },
      update: { count: { increment: 1 } },
    });
    if (count > OTP_DAILY_LIMIT) {
      this.logger.warn('OTP refused: daily limit reached');
      throw new HttpException(
        OTP_DAILY_LIMIT_ERROR,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (count === 1) {
      // پاک‌سازی روزهای قدیمی؛ شکستش نباید ورود را خراب کند
      this.prisma.otpDailyCount
        .deleteMany({ where: { day: { lt: key.day } } })
        .catch(() => undefined);
    }

    const code = String(randomInt(100_000, 1_000_000));
    try {
      await this.sms.sendOtp(phone, code);
    } catch (error) {
      // پیامکی که نرفته از سهم روزانه کم نمی‌شود
      await this.prisma.otpDailyCount
        .update({
          where: { nationalCode_phone_day: key },
          data: { count: { decrement: 1 } },
        })
        .catch(() => undefined);
      throw error;
    }
    await this.prisma.employeeOtp.upsert({
      where: { employeeId: employee.id },
      create: {
        employeeId: employee.id,
        codeHash: this.hashOtp(employee.id, code),
        expiresAt: new Date(now.getTime() + OTP_EXPIRY_SECONDS * 1000),
        sentAt: now,
      },
      update: {
        codeHash: this.hashOtp(employee.id, code),
        expiresAt: new Date(now.getTime() + OTP_EXPIRY_SECONDS * 1000),
        attempts: 0,
        sentAt: now,
      },
    });
    return result;
  }

  async verifyOtp(
    nationalCode: string,
    phone: string,
    code: string,
    info?: SessionInfo,
  ) {
    const employee = await this.prisma.employee.findFirst({
      where: {
        deletedAt: null,
        nationalCode,
        phone,
        isActive: true,
        company: { isActive: true },
      },
      include: { company: true, otp: true },
      orderBy: { createdAt: 'asc' },
    });
    const otp = employee?.otp;
    if (
      !employee ||
      !otp ||
      otp.expiresAt <= new Date() ||
      otp.attempts >= MAX_OTP_ATTEMPTS
    ) {
      throw new UnauthorizedException('کد نامعتبر یا منقضی شده است');
    }

    if (otp.codeHash !== this.hashOtp(employee.id, code)) {
      await this.prisma.employeeOtp.update({
        where: { employeeId: employee.id },
        data: { attempts: { increment: 1 } },
      });
      throw new UnauthorizedException('کد نامعتبر یا منقضی شده است');
    }

    await this.prisma.employeeOtp.delete({
      where: { employeeId: employee.id },
    });
    const payload: JwtPayload = {
      sid: randomUUID(),
      sub: employee.id,
      nationalCode: employee.nationalCode,
      authMethod: 'OTP',
      requiresPasswordSetup: !employee.passwordHash,
    };
    const accessToken = await this.startSession(payload, info);
    this.sms.sendLoginNotice(phone, new Date());
    return {
      accessToken,
      employee: this.toProfile(employee),
      requiresPasswordSetup: !employee.passwordHash,
    };
  }

  async setInitialPassword(payload: JwtPayload, password: string) {
    if (payload.authMethod !== 'OTP') {
      throw new UnauthorizedException(
        'برای تعیین رمز اولیه با کد یک‌بارمصرف وارد شوید',
      );
    }
    const employee = await this.prisma.employee.findUnique({
      where: { id: payload.sub },
      select: { passwordHash: true, isActive: true },
    });
    if (!employee?.isActive) throw new UnauthorizedException();
    if (employee.passwordHash) {
      throw new BadRequestException('رمز عبور قبلاً تعیین شده است');
    }
    const accessToken = await this.jwt.signAsync(
      {
        sid: payload.sid,
        sub: payload.sub,
        nationalCode: payload.nationalCode,
        authMethod: payload.authMethod,
        requiresPasswordSetup: false,
      },
      {
        expiresIn: Math.max(
          1,
          (payload.exp ?? 0) - Math.floor(Date.now() / 1000),
        ),
      },
    );
    await this.prisma.employee.update({
      where: { id: payload.sub },
      data: { passwordHash: await bcrypt.hash(password, 10) },
    });
    return { ok: true, accessToken };
  }

  async profile(employeeId: string) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      include: { company: true },
    });
    if (
      !employee ||
      employee.deletedAt ||
      !employee.isActive ||
      !employee.company.isActive
    ) {
      throw new UnauthorizedException();
    }
    return this.toProfile(employee);
  }

  /** تغییر رمز عبور — رمز فعلی باید درست باشد و رمز جدید متفاوت */
  async changePassword(
    employeeId: string,
    currentPassword: string,
    newPassword: string,
  ) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      include: { company: true },
    });
    if (
      !employee ||
      employee.deletedAt ||
      !employee.isActive ||
      !employee.company.isActive
    ) {
      throw new UnauthorizedException();
    }
    if (!employee.passwordHash) {
      throw new BadRequestException(
        'ابتدا با کد یک‌بارمصرف رمز خود را تعیین کنید',
      );
    }
    if (!(await bcrypt.compare(currentPassword, employee.passwordHash))) {
      throw new BadRequestException('رمز عبور فعلی نادرست است');
    }
    if (await bcrypt.compare(newPassword, employee.passwordHash)) {
      throw new BadRequestException('رمز جدید نباید با رمز فعلی یکی باشد');
    }

    await this.prisma.employee.update({
      where: { id: employeeId },
      data: { passwordHash: await bcrypt.hash(newPassword, 10) },
    });
    return { ok: true };
  }

  async sessions(payload: JwtPayload): Promise<EmployeeSessionView[]> {
    const sessions = await this.prisma.employeeSession.findMany({
      where: {
        employeeId: payload.sub,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
    });
    return sessions.map((session) => ({
      id: session.id,
      device: deviceLabel(session.userAgent),
      ipAddress: session.ipAddress,
      createdAt: session.createdAt.toISOString(),
      lastSeenAt: session.lastSeenAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      isCurrent: session.id === payload.sid,
    }));
  }

  async revokeSession(payload: JwtPayload, id: string) {
    const result = await this.prisma.employeeSession.updateMany({
      where: {
        id,
        employeeId: payload.sub,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { revokedAt: new Date() },
    });
    if (!result.count) throw new NotFoundException('نشست فعال پیدا نشد');
    return { ok: true };
  }

  async revokeOtherSessions(payload: JwtPayload) {
    await this.prisma.employeeSession.updateMany({
      where: {
        employeeId: payload.sub,
        id: { not: payload.sid },
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });
    return { ok: true };
  }

  private async startSession(
    payload: JwtPayload,
    info?: SessionInfo,
  ): Promise<string> {
    const accessToken = await this.jwt.signAsync(payload, {
      expiresIn: SESSION_TTL_SECONDS,
    });
    await this.prisma.employeeSession.create({
      data: {
        id: payload.sid,
        employeeId: payload.sub,
        userAgent: info?.userAgent ?? null,
        ipAddress: info?.ipAddress ?? null,
        expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000),
      },
    });
    return accessToken;
  }

  private hashOtp(employeeId: string, code: string): string {
    const secret = process.env.OTP_SECRET || process.env.JWT_SECRET;
    if (!secret) throw new Error('OTP_SECRET or JWT_SECRET must be configured');
    return createHmac('sha256', secret)
      .update(`${employeeId}:${code}`)
      .digest('hex');
  }

  private toProfile(employee: {
    id: string;
    nationalCode: string;
    personnelCode: string;
    birthDate?: Date | null;
    firstName: string;
    lastName: string;
    phone: string | null;
    organizationalRank:
      'CEO' | 'MANAGER' | 'DEPUTY' | 'HEAD' | 'EMPLOYEE' | 'EMPLOYEE_SPOUSE';
    avatarFile?: string | null;
    company: { id: string; name: string; logoUrl?: string | null };
  }): EmployeeProfile {
    return {
      id: employee.id,
      nationalCode: employee.nationalCode,
      personnelCode: employee.personnelCode,
      birthDate: employee.birthDate?.toISOString().slice(0, 10) ?? null,
      birthdayToday: employee.birthDate
        ? isBirthdayToday(employee.birthDate)
        : false,
      firstName: employee.firstName,
      lastName: employee.lastName,
      phone: employee.phone,
      avatarUrl: AvatarService.url(employee.avatarFile),
      company: {
        id: employee.company.id,
        name: employee.company.name,
        logoUrl: employee.company.logoUrl ?? null,
      },
      organizationalRank: employee.organizationalRank,
    };
  }
}

function isBirthdayToday(birthDate: Date): boolean {
  const formatter = new Intl.DateTimeFormat('en-US-u-ca-persian', {
    timeZone: 'Asia/Tehran',
    month: 'numeric',
    day: 'numeric',
  });
  // Birth dates are date-only, so avoid Tehran midnight shifting the stored day.
  const birth = new Date(`${birthDate.toISOString().slice(0, 10)}T12:00:00Z`);
  return formatter.format(birth) === formatter.format(new Date());
}
