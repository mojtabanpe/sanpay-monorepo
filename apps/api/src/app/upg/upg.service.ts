import { tourismSms } from '../auth/tourism-sms';
import { HotelHoldRejected } from './hotel-hold-rejected';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import {
  UpgIntentView,
  UpgLine,
  UpgPayResponse,
  UpgSource,
} from '@sanpay/models';
import { randomUUID } from 'node:crypto';
import {
  GatewayPayment,
  GatewayPaymentStatus,
  PaymentIntent,
  PaymentIntentPurpose,
  PaymentIntentStatus,
  Prisma,
} from '../../generated/prisma/client';
import { SmsService } from '../auth/sms.service';
import {
  lateGatewayWalletCreditSms,
  notifyEmployeeSms,
  walletRefundSms,
} from '../auth/status-sms';
import { PrismaService } from '../prisma/prisma.service';
import { GatewayRegistry } from './gateways/gateway.registry';
import {
  GatewayCallback,
  GatewayInquiry,
  GatewayPaymentRef,
  GatewayVerified,
  PaymentGateway,
} from './gateways/payment-gateway';
import { WELFARE_DEFINITION, ensurePersonalWallet } from './personal-wallet';
import {
  defaultUpgPublicUrl,
  normalizeEmployeePublicOrigin,
  publicUrlForIntent,
} from './employee-public-url';
import { CreateIntentInput, Tx, UpgError, UpgFulfiller } from './upg.types';
import { planRefund, refundAvailable, refundSources } from './upg-refund-plan';

import {
  tomanLog,
  tomanOperation,
  tomanError,
  withTomanTrace,
} from '../toman/toman-log';

const DEFAULT_TTL_MS = 15 * 60_000;
/**
 * پرداختی که کاربر در درگاه رها کرده، بعد از انقضای intent تا این مدت هم
 * منتظر callback می‌ماند — بعضی کاربرها چند دقیقه در صفحهٔ بانک می‌مانند.
 */
const GATEWAY_GRACE_MS = 20 * 60_000;
const OPEN: PaymentIntentStatus[] = ['PENDING', 'AWAITING_GATEWAY'];
/** پرداخت بی‌callback از این سن به بعد از درگاه استعلام می‌شود */
const RECONCILE_AFTER_MS = 5 * 60_000;
/** فاصلهٔ دو استعلام یک پرداخت */
const RECONCILE_EVERY_MS = 3 * 60_000;
/** پرداختی که هرگز شناسهٔ درگاه نگرفت، بعد از این مدت بسته می‌شود */
const ORPHAN_AFTER_MS = 60 * 60_000;

/**
 * UPG — درگاه پرداخت یکپارچه (docs/upg.md).
 *
 * قاعدهٔ اصلی: **فقط این سرویس** `spent` کیف پول را برای خرید و برگشت تغییر
 * می‌دهد. سهم کارت اول به کیف پول شخصی (پنهان) واریز می‌شود و همان لحظه همراه
 * سهم اعتبار، در یک تراکنش دیتابیس، یک‌جا کسر می‌شود. اگر نهایی‌سازی خرید
 * شکست بخورد، همه‌چیز به منبع خودش برمی‌گردد — سهم کارت به کیف پول شخصی،
 * که کارمند می‌تواند به کارت برگرداند.
 */
/**
 * خرید گردشگری (هتل/پرواز) اول از ماندهٔ نقدی کارمند برمی‌دارد. خرید
 * فروشگاهی ترتیب قبلی (اول اعتبار رفاهی) را نگه می‌دارد.
 */
export function personalFirst(intent: Pick<PaymentIntent, 'purpose'>): boolean {
  return intent.purpose !== 'STORE';
}

@Injectable()
export class UpgService {
  private readonly logger = new Logger(UpgService.name);
  private readonly fulfillers = new Map<PaymentIntentPurpose, UpgFulfiller>();
  private expiring = false;
  private reconciling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateways: GatewayRegistry,
    @Optional() private readonly sms?: SmsService,
  ) {}

  register(fulfiller: UpgFulfiller): void {
    this.fulfillers.set(fulfiller.purpose, fulfiller);
  }

  /** پیش‌فرض آدرس عمومی — برای تنظیمات داشبورد و mock؛ هر intent می‌تواند دامنهٔ خودش را داشته باشد */
  get publicUrl(): string {
    return defaultUpgPublicUrl();
  }

  // ─── ساخت و نمایش ────────────────────────────────────────────────────────

  async createIntent(
    input: CreateIntentInput,
    tx: Tx = this.prisma,
  ): Promise<PaymentIntent> {
    if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
      throw new BadRequestException('مبلغ پرداخت باید بیشتر از صفر باشد');
    }
    return tx.paymentIntent.create({
      data: {
        employeeId: input.employeeId,
        purpose: input.purpose,
        targetId: input.targetId,
        title: input.title,
        subtitle: input.subtitle ?? null,
        amount: BigInt(input.amount),
        allowedAllocationIds: input.allowedAllocationIds,
        storeId: input.storeId ?? null,
        merchantIntentId: input.merchantIntentId ?? null,
        publicOrigin: normalizeEmployeePublicOrigin(input.publicOrigin),
        expiresAt: new Date(Date.now() + (input.ttlMs ?? DEFAULT_TTL_MS)),
      },
    });
  }

  /**
   * دامنهٔ مبدأ خرید را یک‌بار روی intent می‌نویسد — فقط اگر هنوز خالی باشد و
   * Host درخواست در فهرست مجاز باشد.
   */
  async pinPublicOriginIfUnset(
    employeeId: string,
    intentId: string,
    origin: string | null,
  ): Promise<void> {
    const normalized = normalizeEmployeePublicOrigin(origin);
    if (!normalized) return;
    await this.prisma.paymentIntent.updateMany({
      where: {
        id: intentId,
        employeeId,
        publicOrigin: null,
      },
      data: { publicOrigin: normalized },
    });
  }

  async view(employeeId: string, intentId: string): Promise<UpgIntentView> {
    const intent = await this.owned(employeeId, intentId);
    return this.toView(intent);
  }

  // ─── پرداخت ──────────────────────────────────────────────────────────────

  /**
   * کارمند تقسیم را انتخاب کرده. سهم هر منبع از `lines` و باقی‌مانده با کارت.
   * اگر سهم کارت صفر است همین‌جا کسر و نهایی می‌شود؛ وگرنه آدرس درگاه برمی‌گردد.
   */
  async pay(
    employeeId: string,
    intentId: string,
    lines: UpgLine[],
    options?: { quotedFee?: number; publicOrigin?: string | null },
  ): Promise<UpgPayResponse> {
    await this.pinPublicOriginIfUnset(
      employeeId,
      intentId,
      options?.publicOrigin ?? null,
    );
    const intent = await this.owned(employeeId, intentId);
    this.assertOpen(intent);

    const sources = await this.sourcesFor(intent);
    const plan = this.validatePlan(intent, sources, lines);
    this.assertPaymentOrder(intent, sources, plan);
    const planned = plan.reduce((sum, line) => sum + line.amount, 0);
    const gatewayAmount = Number(intent.amount) - planned;

    const fee = gatewayAmount > 0 ? bankFee() : 0;
    if (gatewayAmount > 0 && (options?.quotedFee ?? 0) !== fee) {
      throw new BadRequestException(
        'کارمزد تغییر کرده است. صفحه پرداخت را دوباره باز کنید.',
      );
    }
    if (!Number.isSafeInteger(gatewayAmount + fee))
      throw new BadRequestException('مبلغ پرداخت نامعتبر است');
    if (gatewayAmount > 0 && !this.cardAllowed(intent)) {
      throw new BadRequestException(
        intent.purpose === 'STORE'
          ? 'خرید فروشگاهی فقط از اعتبار انجام می‌شود؛ مازاد را در فروشگاه با کارت بپردازید'
          : 'پرداخت با کارت فعلاً در دسترس نیست؛ کل مبلغ باید از اعتبار پرداخت شود',
      );
    }

    await this.prisma.paymentIntent.update({
      where: { id: intent.id },
      data: {
        plan: plan as unknown as Prisma.InputJsonValue,
        gatewayAmount: BigInt(gatewayAmount),
        failureReason: null,
      },
    });

    if (gatewayAmount === 0) {
      await this.settle(intent.id, OPEN);
      return { kind: 'done', intent: await this.view(employeeId, intentId) };
    }
    return this.startGateway(intent, gatewayAmount, fee);
  }

  /**
   * تقسیم پیش‌فرض (اول اعتبار) را ذخیره می‌کند و اگر اعتبار کفاف داد، همین‌جا
   * پرداخت را نهایی می‌کند. برای پرداخت‌هایی که کارمند پشت اپ نیست — پرداخت
   * با OTP از پنل فروشگاه. اگر سهم کارت ماند، intent برای کارمند باز می‌ماند.
   */
  async settleWithCredit(intentId: string): Promise<{
    intent: PaymentIntent;
    creditAmount: number;
    cardAmount: number;
  }> {
    const intent = await this.prisma.paymentIntent.findUniqueOrThrow({
      where: { id: intentId },
    });
    const plan = this.suggest(intent, await this.sourcesFor(intent));
    const creditAmount = plan.reduce((sum, line) => sum + line.amount, 0);
    const cardAmount = Number(intent.amount) - creditAmount;

    await this.prisma.paymentIntent.update({
      where: { id: intent.id },
      data: {
        plan: plan as unknown as Prisma.InputJsonValue,
        gatewayAmount: BigInt(cardAmount),
      },
    });
    if (cardAmount === 0) {
      await this.settle(intent.id, OPEN);
    }
    return {
      intent: await this.prisma.paymentIntent.findUniqueOrThrow({
        where: { id: intent.id },
      }),
      creditAmount,
      cardAmount,
    };
  }

  async cancel(employeeId: string, intentId: string): Promise<UpgIntentView> {
    const intent = await this.owned(employeeId, intentId);
    const claimed = await this.prisma.paymentIntent.updateMany({
      where: { id: intent.id, status: { in: OPEN } },
      data: { status: 'CANCELED' },
    });
    if (claimed.count === 1) {
      await this.abandon(intent);
    }
    return this.view(employeeId, intentId);
  }

  // ─── درگاه ───────────────────────────────────────────────────────────────

  private async startGateway(
    intent: PaymentIntent,
    principal: number,
    fee = bankFee(),
  ): Promise<UpgPayResponse> {
    // درگاه هرگز با مبلغ صفر یا منفی باز نمی‌شود
    const amount = principal + fee;
    if (!(principal > 0)) {
      throw new BadRequestException('سهم کارت باید بیشتر از صفر باشد');
    }
    const employee = await this.prisma.employee.findUniqueOrThrow({
      where: { id: intent.employeeId },
      select: { phone: true },
    });

    const baseUrl = publicUrlForIntent(intent);
    for (const gateway of this.gateways.candidates()) {
      const payment = await this.prisma.gatewayPayment.create({
        data: {
          intentId: intent.id,
          employeeId: intent.employeeId,
          gateway: gateway.key,
          trackerId: randomUUID(),
          amount: BigInt(principal),
          bankFee: BigInt(fee),
        },
      });
      try {
        const created = await tomanOperation(
          'payment.create',
          {
            gateway: gateway.key,
            mode: gateway.simulated ? 'mock' : 'live',
            paymentId: payment.id,
            intentId: intent.id,
            trackerId: payment.trackerId,
            amountToman: amount,
          },
          () =>
            gateway.create({
              amountRial: amount,
              trackerId: payment.trackerId,
              callbackUrl: `${baseUrl}/api/upg/callback/${gateway.key}`,
              mobile: employee.phone,
            }),
        );
        await this.prisma.gatewayPayment.update({
          where: { id: payment.id },
          data: {
            ref: created.ref,
            status: 'REDIRECTED',
            raw: json(created.raw),
          },
        });
        await this.prisma.paymentIntent.updateMany({
          where: { id: intent.id, status: { in: OPEN } },
          data: { status: 'AWAITING_GATEWAY' },
        });
        tomanLog('payment.redirect_ready', {
          gateway: gateway.key,
          paymentId: payment.id,
          intentId: intent.id,
          trackerId: payment.trackerId,
          ref: created.ref,
          status: 'REDIRECTED',
        });
        return { kind: 'redirect', url: created.redirectUrl };
      } catch (error) {
        tomanLog(
          'payment.create_or_persist_failed',
          {
            gateway: gateway.key,
            paymentId: payment.id,
            intentId: intent.id,
            trackerId: payment.trackerId,
            ...tomanError(error),
          },
          'error',
        );
        this.logger.error(
          `ساخت پرداخت در درگاه ${gateway.key} شکست خورد — درگاه بعدی`,
          error instanceof Error ? error.stack : String(error),
        );
        await this.prisma.gatewayPayment.update({
          where: { id: payment.id },
          data: { status: 'FAILED', error: messageOf(error) },
        });
      }
    }
    tomanLog(
      'payment.no_gateway',
      { intentId: intent.id, reason: 'no_successful_gateway' },
      'error',
    );
    throw new ServiceUnavailableException(
      'درگاه پرداخت در دسترس نیست؛ کمی بعد دوباره تلاش کنید',
    );
  }

  /**
   * بازگشت کاربر از درگاه. به محتوای callback برای تصمیم اعتماد نمی‌شود: فقط
   * پرداخت ما را پیدا می‌کند و نتیجه از verify درگاه می‌آید. همیشه آدرسی
   * برمی‌گرداند که کاربر به آن هدایت شود.
   */
  async handleCallback(
    gatewayKey: string,
    body: Record<string, unknown>,
  ): Promise<string> {
    return tomanOperation(
      'payment.callback',
      { source: 'callback', gateway: gatewayKey },
      () => this.handleCallbackImpl(gatewayKey, body),
    );
  }

  private async handleCallbackImpl(
    gatewayKey: string,
    body: Record<string, unknown>,
  ): Promise<string> {
    const gateway = this.gateways.get(gatewayKey);
    if (!gateway) return `${defaultUpgPublicUrl()}/home`;

    const callback = gateway.parseCallback(body);
    tomanLog('payment.callback_received', {
      gateway: gatewayKey,
      source: 'callback',
      trackerId: callback.trackerId,
      ref: callback.ref,
    });
    const payment = callback.trackerId
      ? await this.prisma.gatewayPayment.findUnique({
          where: { trackerId: callback.trackerId },
        })
      : null;
    if (!payment || payment.gateway !== gateway.key) {
      tomanLog(
        'payment.callback_unmatched',
        {
          gateway: gatewayKey,
          trackerId: callback.trackerId,
          reason: 'payment_not_found_or_wrong_gateway',
        },
        'warn',
      );
      this.logger.warn(`callback بدون پرداخت متناظر از ${gatewayKey}`);
      return `${defaultUpgPublicUrl()}/home`;
    }
    const intent = await this.prisma.paymentIntent.findUnique({
      where: { id: payment.intentId },
      select: { publicOrigin: true },
    });
    const baseUrl = publicUrlForIntent(intent ?? {});
    const home = `${baseUrl}/home`;
    if (!intent) return home;
    await withTomanTrace({ source: 'callback' }, () =>
      this.resolvePayment(gateway, payment, callback),
    );
    return `${baseUrl}/upg/${payment.intentId}/result`;
  }

  /**
   * تکلیف یک پرداخت باز (CREATED/REDIRECTED) را روشن می‌کند — از callback یا
   * از cron استعلام. verify فقط وقتی صدا زده می‌شود که intent هنوز منتظر
   * همین پرداخت است؛ وگرنه پرداخت بسته می‌شود و درگاه خودش پول را به کارت
   * برمی‌گرداند. `known` نتیجهٔ verifyشده‌ای است که استعلام از قبل فهمیده —
   * آن پول قطعاً گرفته شده، پس حتی برای intent بسته به کیف پول شخصی می‌رود.
   */
  private async resolvePayment(
    gateway: PaymentGateway,
    payment: GatewayPayment,
    callback: GatewayCallback | null,
    known?: GatewayVerified,
  ): Promise<void> {
    return tomanOperation(
      'payment.resolve',
      {
        gateway: payment.gateway,
        paymentId: payment.id,
        intentId: payment.intentId,
        trackerId: payment.trackerId,
        ref: payment.ref,
        previousStatus: payment.status,
      },
      () => this.resolvePaymentImpl(gateway, payment, callback, known),
    );
  }

  private async resolvePaymentImpl(
    gateway: PaymentGateway,
    payment: GatewayPayment,
    callback: GatewayCallback | null,
    known?: GatewayVerified,
  ): Promise<void> {
    // callback تکراری یا refresh صفحه
    if (payment.status !== 'REDIRECTED' && payment.status !== 'CREATED') {
      tomanLog('payment.resolve_skipped', {
        reason: 'already_resolved',
        status: payment.status,
      });
      return;
    }
    if (callback?.ref && payment.ref && callback.ref !== payment.ref) {
      tomanLog(
        'payment.callback_ref_mismatch',
        { reason: 'ref_mismatch' },
        'error',
      );
      await this.failGateway(payment, 'شناسهٔ پرداخت در callback مطابقت ندارد');
      return;
    }

    const intent = await this.prisma.paymentIntent.findUniqueOrThrow({
      where: { id: payment.intentId },
    });
    const waiting = await this.isWaitingFor(intent, payment);
    if (!waiting && !known?.ok) {
      tomanLog('payment.verify_skipped', {
        reason: 'intent_not_waiting',
        status: intent.status,
      });
      // intent دیگر منتظر این پرداخت نیست (منقضی/لغو/تلاش تازه‌تر). verify
      // نمی‌کنیم تا درگاه خودش پول را به کارت برگرداند.
      await this.failGateway(
        payment,
        'درخواست پرداخت دیگر منتظر این پرداخت نبود؛ verify نشد',
      );
      return;
    }

    let verified: GatewayVerified;
    if (known) {
      verified = known;
    } else {
      try {
        verified = await gateway.verify(gatewayRef(payment), callback);
      } catch (error) {
        // پاسخ verify نرسید: نه می‌دانیم پول گرفته شد نه برعکس — بررسی دستی
        verified = {
          ok: false,
          unknown: true,
          amountRial: null,
          error: messageOf(error),
        };
      }
    }

    tomanLog('payment.verification_result', {
      status: verified.ok
        ? 'verified'
        : verified.pending
          ? 'pending'
          : verified.unknown
            ? 'unknown'
            : 'failed',
      amountRial: verified.amountRial,
      expectedAmountRial: grossAmount(payment),
    });
    if (verified.pending) {
      // درگاه می‌گوید کاربر هنوز در بانک است، یا جوابی نرسید — cron استعلام
      // بعداً دوباره می‌پرسد
      this.logger.warn(
        `پرداخت ${payment.id} هنوز نزد درگاه باز است — به استعلام سپرده شد`,
      );
      return;
    }
    if (verified.unknown) {
      await this.markUnknown(
        payment,
        verified.error ?? 'وضعیت پرداخت نامعلوم است',
        verified.raw,
      );
      return;
    }
    if (!verified.ok) {
      await this.failGateway(
        payment,
        verified.error ?? 'پرداخت انجام نشد',
        verified.raw,
      );
      await this.reopenIntent(payment);
      return;
    }
    if (verified.amountRial !== grossAmount(payment)) {
      tomanLog(
        'payment.amount_mismatch',
        {
          amountRial: verified.amountRial,
          expectedAmountRial: grossAmount(payment),
        },
        'error',
      );
      // پول گرفته شده ولی مبلغش با ما نمی‌خواند — هیچ تصمیم خودکاری امن نیست
      await this.markUnknown(
        payment,
        `مبلغ تأییدشده (${verified.amountRial}) با مبلغ پرداخت مطابقت ندارد`,
        verified.raw,
      );
      return;
    }

    const toppedUp = await this.prisma.$transaction((tx) =>
      this.topUpVerified(
        tx,
        payment,
        ['CREATED', 'REDIRECTED'],
        {
          psp: verified.psp ?? null,
          terminal: verified.terminal ?? null,
          traceNumber: verified.traceNumber ?? null,
          referenceNumber: verified.referenceNumber ?? null,
          maskedCard: verified.maskedCard ?? null,
          raw: json(verified.raw),
        },
        `پرداخت با کارت — ${intent.title}`,
      ),
    );

    tomanLog('payment.topup_committed', {
      changed: toppedUp,
      reason: waiting ? 'intent_waiting' : 'intent_closed',
    });
    if (toppedUp && waiting) {
      await this.settle(intent.id, ['AWAITING_GATEWAY']);
    } else if (toppedUp) {
      this.logger.warn(
        `پرداخت ${payment.id} بعد از بسته‌شدن intent تأیید شد — مبلغ در کیف پول شخصی ماند`,
      );
      notifyEmployeeSms(
        this.prisma,
        this.sms,
        payment.employeeId,
        lateGatewayWalletCreditSms({
          amount: payment.amount,
          purpose: intent.purpose,
        }),
      );
    }
  }

  /**
   * پول قطعاً گرفته شد: پرداخت VERIFIED و مبلغش به کیف پول شخصی واریز می‌شود
   * (`cap += amount` + تراکنش `TOPUP`). **تنها جای این پول** — callback،
   * استعلام cron و تأیید دستی داشبورد همه از همین می‌گذرند. ادعای وضعیت
   * شرطی است (`from`)، پس دو مسیر هم‌زمان هرگز دوبار واریز نمی‌کنند.
   *
   * @returns `false` اگر پرداخت دیگر در یکی از وضعیت‌های `from` نبود
   */
  private async topUpVerified(
    tx: Tx,
    payment: GatewayPayment,
    from: GatewayPaymentStatus[],
    details: Prisma.GatewayPaymentUpdateManyMutationInput,
    note: string,
  ): Promise<boolean> {
    const claimed = await tx.gatewayPayment.updateMany({
      where: { id: payment.id, status: { in: from } },
      data: { ...details, status: 'VERIFIED', verifiedAt: new Date() },
    });
    if (claimed.count !== 1) return false;

    const personal = await ensurePersonalWallet(tx, payment.employeeId);
    await tx.walletAllocation.update({
      where: { id: personal.id },
      data: { cap: { increment: payment.amount } },
    });
    await tx.transaction.create({
      data: {
        type: 'TOPUP',
        amount: payment.amount,
        employeeId: payment.employeeId,
        allocationId: personal.id,
        intentId: payment.intentId,
        gatewayPaymentId: payment.id,
        note,
      },
    });
    return true;
  }

  /** intent در انتظار درگاه است و آخرین تلاشش همین پرداخت است */
  private async isWaitingFor(
    intent: PaymentIntent,
    payment: GatewayPayment,
  ): Promise<boolean> {
    if (intent.status !== 'AWAITING_GATEWAY') return false;
    const latest = await this.prisma.gatewayPayment.findFirst({
      where: { intentId: intent.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    return latest?.id === payment.id;
  }

  private async failGateway(
    payment: GatewayPayment,
    error: string,
    raw?: unknown,
    status: 'FAILED' | 'EXPIRED' = 'FAILED',
  ): Promise<void> {
    const changed = await this.prisma.gatewayPayment.updateMany({
      where: { id: payment.id, status: { in: ['CREATED', 'REDIRECTED'] } },
      data: { status, error, raw: json(raw) },
    });
    tomanLog(
      'payment.closed',
      {
        paymentId: payment.id,
        trackerId: payment.trackerId,
        intentId: payment.intentId,
        status,
        changed: changed.count,
      },
      'warn',
    );
  }

  /** پرداخت کارتی نشد — کارمند می‌تواند دوباره تلاش کند */
  private async reopenIntent(payment: GatewayPayment): Promise<void> {
    const intent = await this.prisma.paymentIntent.findUniqueOrThrow({
      where: { id: payment.intentId },
    });
    if (!(await this.isWaitingFor(intent, payment))) return;
    await this.prisma.paymentIntent.updateMany({
      where: { id: intent.id, status: 'AWAITING_GATEWAY' },
      data: {
        status: 'PENDING',
        failureReason: 'پرداخت با کارت انجام نشد؛ دوباره تلاش کنید',
      },
    });
  }

  /**
   * نتیجه قطعی نیست — دستی بررسی می‌شود و هیچ cronی دوباره سراغش نمی‌رود.
   * شرطی است تا نتیجهٔ قطعیِ یک مسیر هم‌زمان (callback و استعلام) را پاک نکند.
   */
  private async markUnknown(
    payment: GatewayPayment,
    error: string,
    raw?: unknown,
  ): Promise<void> {
    const marked = await this.prisma.gatewayPayment.updateMany({
      where: { id: payment.id, status: { in: ['CREATED', 'REDIRECTED'] } },
      data: { status: 'UNKNOWN', error, raw: json(raw) },
    });
    tomanLog(
      'payment.unknown',
      {
        paymentId: payment.id,
        trackerId: payment.trackerId,
        intentId: payment.intentId,
        changed: marked.count,
        reason: 'manual_review_required',
      },
      'error',
    );
    if (marked.count === 1) {
      this.logger.error(
        `نتیجهٔ پرداخت ${payment.id} نامعلوم ماند — بررسی دستی: ${error}`,
      );
    }
  }

  // ─── بررسی دستی (داشبورد) ─────────────────────────────────────────────────

  /**
   * تصمیم دستی مدیر روی پرداخت UNKNOWN (صف بررسی داشبورد):
   * - `verified`: پول گرفته شده — همان واریز callback (`topUpVerified`). اگر
   *   intent هنوز منتظر همین پرداخت بود، خرید هم نهایی می‌شود؛ وگرنه مبلغ در
   *   کیف پول شخصی می‌ماند و کارمند می‌تواند به کارت برگرداند.
   * - `failed`: پولی گرفته نشده — فقط وضعیت بسته می‌شود، پولی جابه‌جا نمی‌شود.
   *
   * `audit` (یادداشت حسابرسی) در همان تراکنش DB نوشته می‌شود؛ اگر وضعیت
   * هم‌زمان عوض شده باشد هیچ‌کدام ثبت نمی‌شوند.
   */
  async resolveUnknownPayment(
    paymentId: string,
    outcome: 'verified' | 'failed',
    audit: (tx: Tx, payment: GatewayPayment) => Promise<unknown>,
  ): Promise<void> {
    const payment = await this.prisma.gatewayPayment.findUnique({
      where: { id: paymentId },
      include: { intent: { select: { title: true } } },
    });
    if (!payment) throw new NotFoundException('پرداخت درگاه پیدا نشد');
    if (payment.status !== 'UNKNOWN') {
      throw new ConflictException(
        'فقط پرداختی که وضعیتش نامعلوم است دستی بررسی می‌شود',
      );
    }

    const done = await this.prisma.$transaction(async (tx) => {
      const changed =
        outcome === 'verified'
          ? await this.topUpVerified(
              tx,
              payment,
              ['UNKNOWN'],
              {},
              `پرداخت با کارت (تأیید دستی) — ${payment.intent.title}`,
            )
          : (
              await tx.gatewayPayment.updateMany({
                where: { id: payment.id, status: 'UNKNOWN' },
                data: { status: 'FAILED' },
              })
            ).count === 1;
      if (!changed) return false;
      await audit(tx, payment);
      return true;
    });
    if (!done) {
      throw new ConflictException(
        'وضعیت پرداخت هم‌زمان تغییر کرد؛ صفحه را تازه کنید',
      );
    }

    tomanLog('payment.manual_resolved', {
      paymentId: payment.id,
      intentId: payment.intentId,
      trackerId: payment.trackerId,
      status: outcome,
    });
    if (outcome === 'failed') {
      await this.reopenIntent(payment);
      return;
    }
    const intent = await this.prisma.paymentIntent.findUniqueOrThrow({
      where: { id: payment.intentId },
    });
    if (await this.isWaitingFor(intent, payment)) {
      await this.settle(intent.id, ['AWAITING_GATEWAY']);
    } else {
      this.logger.warn(
        `پرداخت ${payment.id} دستی تأیید شد و intent بسته بود — مبلغ در کیف پول شخصی ماند`,
      );
    }
  }

  /** وضعیت فعلی یک پرداخت نزد درگاه، برای کمک به تصمیم دستی — چیزی را تغییر نمی‌دهد */
  async inquirePayment(paymentId: string): Promise<GatewayInquiry> {
    const payment = await this.prisma.gatewayPayment.findUnique({
      where: { id: paymentId },
    });
    if (!payment) throw new NotFoundException('پرداخت درگاه پیدا نشد');
    const gateway = this.gateways.get(payment.gateway);
    if (!gateway || !payment.ref) {
      throw new BadRequestException(
        'این پرداخت هرگز به درگاه نرسید؛ استعلامی ممکن نیست',
      );
    }
    try {
      return await gateway.inquire(gatewayRef(payment));
    } catch (error) {
      throw new ServiceUnavailableException(
        `استعلام از درگاه ممکن نشد: ${messageOf(error)}`,
      );
    }
  }

  // ─── استعلام پرداخت‌های بی‌callback ────────────────────────────────────────

  /**
   * پرداخت‌هایی که callbackشان نرسید (کاربر مرورگر را بست، API پایین بود،
   * تومان کاربر را برنگرداند) از درگاه استعلام می‌شوند. «بازگشته ولی verify
   * نشده» مثل یک callback دیرهنگام رفتار می‌شود؛ «نامعلوم» خود درگاه (`-3`
   * تومان) و هر UNKNOWN ما فقط دستی بررسی می‌شود — نه تکرار، نه برگشت خودکار.
   */
  @Interval(60_000)
  async reconcileGateways(): Promise<void> {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const now = Date.now();
      const open = await this.prisma.gatewayPayment.findMany({
        where: {
          status: { in: ['CREATED', 'REDIRECTED'] },
          createdAt: { lt: new Date(now - RECONCILE_AFTER_MS) },
          OR: [
            { checkedAt: null },
            { checkedAt: { lt: new Date(now - RECONCILE_EVERY_MS) } },
          ],
        },
        orderBy: { createdAt: 'asc' },
        take: 20,
      });
      tomanLog('payment.reconcile_queue', {
        count: open.length,
        source: 'cron',
      });
      for (const payment of open) {
        await tomanOperation(
          'payment.reconcile',
          {
            source: 'cron',
            paymentId: payment.id,
            intentId: payment.intentId,
            trackerId: payment.trackerId,
            gateway: payment.gateway,
          },
          () => this.reconcile(payment),
        ).catch((error) =>
          this.logger.error(
            `استعلام پرداخت ${payment.id} شکست خورد`,
            error instanceof Error ? error.stack : String(error),
          ),
        );
      }
    } catch (error) {
      tomanLog(
        'payment.reconcile_scan_failed',
        { ...tomanError(error) },
        'error',
      );
      throw error;
    } finally {
      this.reconciling = false;
    }
  }

  private async reconcile(payment: GatewayPayment): Promise<void> {
    await this.prisma.gatewayPayment.update({
      where: { id: payment.id },
      data: { checkedAt: new Date() },
    });
    const gateway = this.gateways.get(payment.gateway);
    if (!gateway || !payment.ref) {
      // ساخت پرداخت نیمه‌کاره ماند (crash بین ثبت و پاسخ درگاه) — کاربر هرگز
      // به بانک نرفت
      if (payment.createdAt.getTime() < Date.now() - ORPHAN_AFTER_MS) {
        await this.failGateway(
          payment,
          'پرداخت هرگز به درگاه نرسید',
          undefined,
          'EXPIRED',
        );
        await this.reopenIntent(payment);
      }
      return;
    }

    let inquiry: GatewayInquiry;
    tomanLog('payment.inquiry_started', {
      source: 'reconcile',
      paymentId: payment.id,
      intentId: payment.intentId,
      trackerId: payment.trackerId,
      ref: payment.ref,
    });
    try {
      inquiry = await withTomanTrace(
        {
          source: 'reconcile',
          paymentId: payment.id,
          intentId: payment.intentId,
          trackerId: payment.trackerId,
        },
        () => gateway.inquire(gatewayRef(payment)),
      );
      tomanLog('payment.inquiry_result', {
        paymentId: payment.id,
        intentId: payment.intentId,
        trackerId: payment.trackerId,
        status: inquiry.state,
      });
    } catch (error) {
      tomanLog(
        'payment.inquiry_failed',
        {
          paymentId: payment.id,
          trackerId: payment.trackerId,
          ...tomanError(error),
        },
        'error',
      );
      this.logger.warn(
        `استعلام ${payment.gateway} برای ${payment.id} نرسید: ${messageOf(error)}`,
      );
      return;
    }

    switch (inquiry.state) {
      case 'pending':
        return;
      case 'returned':
        return this.resolvePayment(gateway, payment, null);
      case 'verified':
        return this.resolvePayment(gateway, payment, null, inquiry.verified);
      case 'failed':
      case 'expired':
        await this.failGateway(
          payment,
          inquiry.error ?? 'پرداخت انجام نشد',
          inquiry.raw,
          inquiry.state === 'expired' ? 'EXPIRED' : 'FAILED',
        );
        await this.reopenIntent(payment);
        return;
      case 'unknown':
        await this.markUnknown(
          payment,
          inquiry.error ?? 'وضعیت پرداخت نزد درگاه نامعلوم است',
          inquiry.raw,
        );
        return;
    }
  }

  // ─── کسر یک‌جا و نهایی‌سازی ──────────────────────────────────────────────

  /**
   * همهٔ سهم‌ها (اعتبار + کیف پول شخصی) در یک تراکنش کسر می‌شوند، بعد بخش
   * خرید نهایی می‌کند. اگر کسر شکست بخورد (مانده هم‌زمان تغییر کرد) intent به
   * PENDING برمی‌گردد و پول کارتی در کیف پول شخصی می‌ماند تا در تلاش بعدی
   * به‌عنوان منبع پیشنهاد شود. اگر نهایی‌سازی شکست بخورد، همه‌چیز برمی‌گردد.
   */
  private async settle(
    intentId: string,
    from: PaymentIntentStatus[],
  ): Promise<void> {
    return tomanOperation('payment.fulfillment', { intentId }, () =>
      this.settleImpl(intentId, from),
    );
  }

  private async settleImpl(
    intentId: string,
    from: PaymentIntentStatus[],
  ): Promise<void> {
    let intent: PaymentIntent | null;
    try {
      intent = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.paymentIntent.updateMany({
          where: { id: intentId, status: { in: from } },
          data: { status: 'PROCESSING', failureReason: null },
        });
        if (claimed.count !== 1) return null;
        const current = await tx.paymentIntent.findUniqueOrThrow({
          where: { id: intentId },
        });
        await this.capture(tx, current);
        return current;
      });
    } catch (error) {
      tomanLog(
        'payment.capture_failed',
        {
          ...tomanError(error),
          reason:
            error instanceof HttpException
              ? 'capture_rejected'
              : 'capture_database_or_internal_failure',
        },
        'error',
      );
      await this.prisma.paymentIntent.updateMany({
        where: { id: intentId, status: { in: from } },
        data: {
          status: 'PENDING',
          failureReason: userMessage(
            error,
            'کسر مبلغ ممکن نشد؛ دوباره تلاش کنید',
          ),
        },
      });
      return;
    }
    if (!intent) return;

    const fulfiller = this.fulfillerOf(intent.purpose);
    try {
      await fulfiller.fulfill(intent);
      await this.prisma.paymentIntent.update({
        where: { id: intent.id },
        data: { status: 'COMPLETED', completedAt: new Date() },
      });
      tomanLog('payment.completed', { status: 'COMPLETED' });
    } catch (error) {
      tomanLog(
        'payment.fulfillment_failed',
        { ...tomanError(error), reason: 'refund_to_wallet' },
        'error',
      );
      this.logger.warn(
        `نهایی‌سازی intent ${intent.id} (${intent.purpose}) شکست خورد — برگشت کامل`,
        error instanceof Error ? error.stack : String(error),
      );
      const reason = userMessage(error, 'خرید نهایی نشد؛ مبلغ برگشت داده شد');
      const refunded = await this.refund(intent.id, 'all', reason);
      await this.prisma.paymentIntent.update({
        where: { id: intent.id },
        data: { status: 'FAILED', failureReason: reason },
      });
      if (refunded > 0n) {
        notifyEmployeeSms(
          this.prisma,
          this.sms,
          intent.employeeId,
          error instanceof HotelHoldRejected
            ? tourismSms('HOTEL_REJECTED', error.referenceNo, refunded)
            : intent.purpose === 'FLIGHT' || intent.purpose === 'HOTEL'
              ? tourismSms(
                  intent.purpose === 'FLIGHT'
                    ? 'FLIGHT_FAILED'
                    : 'HOTEL_REJECTED',
                  intent.targetId,
                  refunded,
                )
              : walletRefundSms({ purpose: intent.purpose, amount: refunded }),
        );
      }
    }
  }

  /** کسر خوش‌بینانهٔ هر سطر — دو پرداخت هم‌زمان نمی‌توانند از یک مانده بیش از حد بردارند */
  private async capture(tx: Tx, intent: PaymentIntent): Promise<void> {
    const amounts = new Map<string, bigint>();
    for (const line of (intent.plan ?? []) as unknown as UpgLine[]) {
      amounts.set(
        line.allocationId,
        (amounts.get(line.allocationId) ?? 0n) + BigInt(line.amount),
      );
    }
    if (intent.gatewayAmount > 0n) {
      const personal = await ensurePersonalWallet(tx, intent.employeeId);
      amounts.set(
        personal.id,
        (amounts.get(personal.id) ?? 0n) + intent.gatewayAmount,
      );
    }

    const total = [...amounts.values()].reduce((sum, value) => sum + value, 0n);
    if (total !== intent.amount) {
      tomanLog(
        'payment.capture_rejected',
        { reason: 'plan_total_mismatch' },
        'error',
      );
      throw new UpgError('جمع سهم‌ها با مبلغ پرداخت برابر نیست');
    }

    const now = new Date();
    for (const [allocationId, amount] of amounts) {
      const allocation = await tx.walletAllocation.findUnique({
        where: { id: allocationId },
        include: { definition: true },
      });
      const personal = allocation?.definition.kind === 'PERSONAL';
      if (
        !allocation ||
        allocation.employeeId !== intent.employeeId ||
        (!personal && !intent.allowedAllocationIds.includes(allocation.id))
      ) {
        tomanLog(
          'payment.capture_rejected',
          { allocationId, reason: 'allocation_not_allowed' },
          'warn',
        );
        throw new UpgError('کیف پول انتخاب‌شده برای این پرداخت مجاز نیست');
      }
      if (!allocation.isActive || !allocation.definition.isActive) {
        tomanLog(
          'payment.capture_rejected',
          { allocationId, reason: 'allocation_inactive' },
          'warn',
        );
        throw new UpgError(
          `کیف پول «${allocation.definition.name}» غیرفعال است`,
        );
      }
      if (allocation.expiresAt <= now) {
        tomanLog(
          'payment.capture_rejected',
          { allocationId, reason: 'allocation_expired' },
          'warn',
        );
        throw new UpgError(
          `اعتبار کیف پول «${allocation.definition.name}» منقضی شده است`,
        );
      }
      if (allocation.cap - allocation.spent < amount) {
        tomanLog(
          'payment.capture_rejected',
          { allocationId, reason: 'insufficient_balance', amountToman: amount },
          'warn',
        );
        throw new UpgError(
          personal
            ? 'ماندهٔ پرداخت کارتی کافی نیست'
            : `ماندهٔ کیف پول «${allocation.definition.name}» کافی نیست`,
        );
      }
      const updated = await tx.walletAllocation.updateMany({
        where: { id: allocation.id, spent: allocation.spent },
        data: { spent: allocation.spent + amount },
      });
      if (updated.count !== 1) {
        tomanLog(
          'payment.capture_rejected',
          { allocationId, reason: 'concurrent_balance_change' },
          'warn',
        );
        throw new UpgError(
          'ماندهٔ کیف پول هم‌زمان تغییر کرد؛ دوباره تلاش کنید',
        );
      }
      await tx.transaction.create({
        data: {
          type: 'PURCHASE',
          amount,
          employeeId: intent.employeeId,
          allocationId: allocation.id,
          storeId: intent.storeId,
          intentId: intent.id,
          note: intent.title,
        },
      });
    }
  }

  // ─── برگشت ───────────────────────────────────────────────────────────────

  /**
   * برگشت پول یک خرید به منابعش. اول کیف پول شخصی (پول خود کارمند)، بعد
   * کیف‌پول‌های رفاهی. هرگز بیشتر از خالص کسرشدهٔ این intent برنمی‌گردد،
   * پس تکرار بی‌خطر است — ولی idempotency «این برگشت قبلاً انجام شده» با
   * بخش خرید است (مثلاً `HotelBooking.refundedAmount`).
   *
   * @returns مبلغی که واقعاً برگشت (ریال)
   */
  async refund(
    intentId: string,
    amount: bigint | number | 'all',
    note: string,
    tx?: Tx,
  ): Promise<bigint> {
    const run = async (db: Tx): Promise<bigint> => {
      const rows = await db.transaction.findMany({
        where: { intentId, type: { in: ['PURCHASE', 'REFUND'] } },
        include: { allocation: { include: { definition: true } } },
        orderBy: { createdAt: 'asc' },
      });

      const sources = refundSources(
        rows.map((row) => ({
          allocationId: row.allocationId,
          type: row.type,
          amount: row.amount,
          personal: row.allocation.definition.kind === 'PERSONAL',
        })),
      );
      if (refundAvailable(sources) <= 0n) return 0n;

      // spent هرگز نباید منفی شود؛ planRefund سهم هر منبع را به spent فعلی‌اش محدود می‌کند
      const allocations = new Map<
        string,
        { employeeId: string; spent: bigint }
      >();
      for (const source of sources) {
        if (source.net <= 0n) continue;
        const allocation = await db.walletAllocation.findUniqueOrThrow({
          where: { id: source.allocationId },
        });
        allocations.set(source.allocationId, allocation);
      }
      const plan = planRefund(
        sources,
        amount === 'all' ? 'all' : BigInt(amount),
        (id) => allocations.get(id)?.spent ?? 0n,
      );

      let refunded = 0n;
      for (const { allocationId, amount: back } of plan) {
        const allocation = allocations.get(allocationId);
        if (!allocation) continue; // planRefund فقط منابع خوانده‌شده را برمی‌گرداند
        await db.walletAllocation.update({
          where: { id: allocationId },
          data: { spent: { decrement: back } },
        });
        await db.transaction.create({
          data: {
            type: 'REFUND',
            amount: back,
            employeeId: allocation.employeeId,
            allocationId,
            intentId,
            note,
          },
        });
        refunded += back;
      }

      if (refunded > 0n) {
        await db.paymentIntent.update({
          where: { id: intentId },
          data: { refundedAmount: { increment: refunded } },
        });
      }
      return refunded;
    };

    return tx ? run(tx) : this.prisma.$transaction(run);
  }

  /**
   * سهم هر منبع در یک خرید، برای رسیدهای بخش‌های خرید. نام کیف پول شخصی
   * («کارت بانکی») همان چیزی است که کارمند باید ببیند.
   */
  async paidSources(
    intentId: string,
  ): Promise<
    { name: string; icon: string | null; amount: number; personal: boolean }[]
  > {
    const rows = await this.prisma.transaction.findMany({
      where: { intentId, type: 'PURCHASE' },
      include: { allocation: { include: { definition: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => ({
      name: row.allocation.definition.name,
      icon: row.allocation.definition.icon,
      amount: Number(row.amount),
      personal: row.allocation.definition.kind === 'PERSONAL',
    }));
  }

  // ─── انقضا ───────────────────────────────────────────────────────────────

  @Interval(60_000)
  async expireStale(): Promise<void> {
    if (this.expiring) return;
    this.expiring = true;
    try {
      const now = Date.now();
      const stale = await this.prisma.paymentIntent.findMany({
        where: {
          OR: [
            { status: 'PENDING', expiresAt: { lt: new Date(now) } },
            {
              status: 'AWAITING_GATEWAY',
              expiresAt: { lt: new Date(now - GATEWAY_GRACE_MS) },
            },
          ],
        },
        take: 50,
      });
      for (const intent of stale) {
        const claimed = await this.prisma.paymentIntent.updateMany({
          where: { id: intent.id, status: intent.status },
          data: { status: 'EXPIRED' },
        });
        if (claimed.count !== 1) continue;
        // پرداخت‌های باز درگاه بسته نمی‌شوند: ممکن است پول گرفته شده باشد.
        // `reconcileGateways` از درگاه می‌پرسد و اگر verify شده بود، مبلغ به
        // کیف پول شخصی (قابل بازگشت) می‌رود.
        await this.abandon(intent);
      }
    } catch (error) {
      this.logger.error(
        'انقضای درخواست‌های پرداخت شکست خورد',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.expiring = false;
    }
  }

  // ─── کمکی‌ها ─────────────────────────────────────────────────────────────

  private async abandon(intent: PaymentIntent): Promise<void> {
    try {
      await this.fulfillerOf(intent.purpose).abandon(intent);
    } catch (error) {
      this.logger.error(
        `آزادسازی intent ${intent.id} شکست خورد`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private fulfillerOf(purpose: PaymentIntentPurpose): UpgFulfiller {
    const fulfiller = this.fulfillers.get(purpose);
    if (!fulfiller) {
      throw new Error(`هیچ fulfiller برای ${purpose} ثبت نشده است`);
    }
    return fulfiller;
  }

  private async owned(employeeId: string, intentId: string) {
    const intent = await this.prisma.paymentIntent.findUnique({
      where: { id: intentId },
    });
    if (!intent) throw new NotFoundException('درخواست پرداخت پیدا نشد');
    if (intent.employeeId !== employeeId) {
      throw new ForbiddenException('این درخواست پرداخت متعلق به شما نیست');
    }
    return intent;
  }

  private assertOpen(intent: PaymentIntent): void {
    if (!OPEN.includes(intent.status)) {
      throw new BadRequestException('این درخواست پرداخت دیگر باز نیست');
    }
    if (intent.expiresAt <= new Date()) {
      throw new BadRequestException(
        'مهلت این پرداخت تمام شده؛ دوباره از ابتدا اقدام کنید',
      );
    }
  }

  /**
   * منابع قابل استفاده: کیف‌پول‌های رفاهیِ مجاز با مانده (زودانقضاترین اول)،
   * و ماندهٔ کیف پول شخصی اگر از پرداخت کارتی قبلی چیزی برگشته باشد.
   */
  private async sourcesFor(intent: PaymentIntent): Promise<UpgSource[]> {
    const now = new Date();
    const [welfare, personal] = await Promise.all([
      this.prisma.walletAllocation.findMany({
        where: {
          id: { in: intent.allowedAllocationIds },
          employeeId: intent.employeeId,
          isActive: true,
          expiresAt: { gt: now },
          definition: { ...WELFARE_DEFINITION, isActive: true },
        },
        include: { definition: true },
        orderBy: { expiresAt: 'asc' },
      }),
      this.prisma.walletAllocation.findFirst({
        where: {
          employeeId: intent.employeeId,
          definition: { kind: 'PERSONAL' },
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const sources: UpgSource[] = welfare
      .map((allocation) => ({
        allocationId: allocation.id,
        name: allocation.definition.name,
        icon: allocation.definition.icon,
        max: Number(allocation.cap - allocation.spent),
        kind: 'WELFARE' as const,
      }))
      .filter((source) => source.max > 0);

    if (personal && personal.cap - personal.spent > 0n) {
      const cash: UpgSource = {
        allocationId: personal.id,
        name: 'مانده از پرداخت‌های کارتی قبلی',
        icon: 'card',
        max: Number(personal.cap - personal.spent),
        kind: 'PERSONAL',
      };
      if (personalFirst(intent)) {
        // ترتیب گردشگری: ماندهٔ نقدی (خودکار و کامل) → کیف گردشگری → کارت
        sources.unshift({ ...cash, locked: true });
      } else {
        sources.push(cash);
      }
    }
    return sources;
  }

  /**
   * ترتیب پرداخت گردشگری روی سرور: ماندهٔ نقدی کارمند (کیف شخصی) باید
   * خودکار و **کامل** — تا سقف مبلغ خرید — برداشت شود؛ کاربر فقط سهم کیف
   * گردشگری را تعیین می‌کند و باقی با کارت است. سطر شخصیِ ناقص، اضافه یا
   * جاافتاده رد می‌شود تا تقسیمی که کاربر تأیید کرده همان باشد که کسر می‌شود.
   */
  private assertPaymentOrder(
    intent: PaymentIntent,
    sources: UpgSource[],
    plan: UpgLine[],
  ): void {
    const cash = sources.find((source) => source.locked);
    if (!cash) return;
    const required = Math.min(cash.max, Number(intent.amount));
    const sent =
      plan.find((line) => line.allocationId === cash.allocationId)?.amount ?? 0;
    if (sent !== required) {
      throw new BadRequestException(
        'ماندهٔ پرداخت‌های کارتی قبلی خودکار و کامل برداشت می‌شود؛ صفحه را تازه کنید و دوباره تلاش کنید',
      );
    }
  }

  /** «اول اعتبار»: هر منبع تا سقفش، به ترتیب، تا مبلغ پر شود */
  private suggest(intent: PaymentIntent, sources: UpgSource[]): UpgLine[] {
    let remaining = Number(intent.amount);
    const lines: UpgLine[] = [];
    for (const source of sources) {
      if (remaining <= 0) break;
      const amount = Math.min(source.max, remaining);
      lines.push({ allocationId: source.allocationId, amount });
      remaining -= amount;
    }
    return lines;
  }

  private validatePlan(
    intent: PaymentIntent,
    sources: UpgSource[],
    lines: UpgLine[],
  ): UpgLine[] {
    const plan = lines.filter((line) => line.amount > 0);
    const seen = new Set<string>();
    let total = 0;
    for (const line of plan) {
      if (!Number.isSafeInteger(line.amount)) {
        throw new BadRequestException('مبلغ باید عدد صحیح باشد');
      }
      if (seen.has(line.allocationId)) {
        throw new BadRequestException('هر کیف پول فقط یک‌بار قابل انتخاب است');
      }
      seen.add(line.allocationId);
      const source = sources.find((s) => s.allocationId === line.allocationId);
      if (!source) {
        throw new BadRequestException(
          'کیف پول انتخاب‌شده برای این پرداخت مجاز نیست',
        );
      }
      if (line.amount > source.max) {
        throw new BadRequestException(
          `مبلغ واردشده از ماندهٔ «${source.name}» بیشتر است`,
        );
      }
      total += line.amount;
    }
    if (total > Number(intent.amount)) {
      throw new BadRequestException('جمع مبالغ از مبلغ پرداخت بیشتر است');
    }
    return plan;
  }

  /** ترکیب اعتبار و کارت فقط برای گردشگری است؛ خرید فروشگاهی فقط از اعتبار */
  private cardAllowed(intent: PaymentIntent): boolean {
    return intent.purpose !== 'STORE' && this.gateways.available;
  }

  private async toView(intent: PaymentIntent): Promise<UpgIntentView> {
    const open = OPEN.includes(intent.status);
    const sources = open ? await this.sourcesFor(intent) : [];
    const lastGateway = await this.prisma.gatewayPayment.findFirst({
      where: { intentId: intent.id },
      orderBy: { createdAt: 'desc' },
    });
    const fulfiller = this.fulfillerOf(intent.purpose);
    let result = null;
    if (intent.status === 'COMPLETED') {
      result = await fulfiller.result(intent).catch((error) => {
        this.logger.error(
          `ساخت نتیجهٔ intent ${intent.id} شکست خورد`,
          error instanceof Error ? error.stack : String(error),
        );
        return null;
      });
    }
    return {
      id: intent.id,
      purpose: intent.purpose,
      status: intent.status,
      title: intent.title,
      subtitle: intent.subtitle,
      amount: Number(intent.amount),
      gatewayAmount: Number(intent.gatewayAmount),
      failureReason: intent.failureReason,
      expiresAt: intent.expiresAt.toISOString(),
      sources,
      suggested: open ? this.suggest(intent, sources) : [],
      cardAvailable: this.cardAllowed(intent),
      bankFee: bankFee(),
      gateway: lastGateway
        ? {
            amount: grossAmount(lastGateway),
            bankFee: Number(lastGateway.bankFee ?? 0n),
            status: lastGateway.status,
            traceNumber: lastGateway.traceNumber,
            referenceNumber: lastGateway.referenceNumber,
            terminal: lastGateway.terminal,
            maskedCard: lastGateway.maskedCard,
          }
        : null,
      result,
      backPath: fulfiller.backPath(intent),
    };
  }
}

export function bankFee(): number {
  const raw = process.env.GATEWAY_BANK_FEE_RIALS?.trim() || '11000';
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw new Error('Invalid GATEWAY_BANK_FEE_RIALS');
  return Number(raw);
}

function grossAmount(payment: GatewayPayment): number {
  return Number(payment.amount + (payment.bankFee ?? 0n));
}

export function gatewayRef(payment: GatewayPayment): GatewayPaymentRef {
  return {
    ref: payment.ref ?? '',
    trackerId: payment.trackerId,
    amountRial: grossAmount(payment),
    createdAt: payment.createdAt,
  };
}

function json(value: unknown): Prisma.InputJsonValue | undefined {
  return value === undefined || value === null
    ? undefined
    : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** پیام خطاهایی که برای کارمند نوشته شده‌اند؛ بقیه با پیام عمومی جایگزین می‌شوند */
function userMessage(error: unknown, fallback: string): string {
  if (error instanceof UpgError) return error.message;
  if (error instanceof HttpException) {
    const response = error.getResponse();
    const message =
      typeof response === 'string'
        ? response
        : (response as { message?: unknown }).message;
    if (typeof message === 'string') return message;
    if (Array.isArray(message) && typeof message[0] === 'string')
      return message[0];
  }
  return fallback;
}
