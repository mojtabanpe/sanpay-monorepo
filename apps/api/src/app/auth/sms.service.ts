/// <reference lib="es2022.intl" />
import { verifyPayload, type TourismNotice } from './tourism-sms';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

/**
 * پاسخ sms.ir — خطاها هم با HTTP 200 برمی‌گردند و فقط `status` معتبر است،
 * پس نباید صرفاً به کد وضعیت HTTP تکیه کرد.
 */
interface SmsIrResponse {
  status?: number;
  message?: string;
  data?: unknown;
}

export interface TestPlainTextSmsResult {
  ok: boolean;
  mode: 'console' | 'smsir';
  lineNumber: number;
  message: string;
  providerStatus?: number | null;
  providerMessage?: string | null;
  httpStatus?: number | null;
}

import { formatNotificationSms, sanitizeSmsText } from './status-sms';

const SMS_IR_VERIFY_URL = 'https://api.sms.ir/v1/send/verify';
const SMS_IR_BULK_URL = 'https://api.sms.ir/v1/send/bulk';
const DEFAULT_SMS_IR_LINE_NUMBER = 1000910100;
const SMS_IR_OK_STATUS = 1;
/** نام پارامتر تعریف‌شده در قالبِ (template) پنل sms.ir */
const OTP_PARAMETER_NAME = 'CODE';
const LOGIN_TEMPLATE_ID = 938507;
const PURCHASE_TEMPLATE_ID = 944060;
const LOGIN_NOTICE_TEMPLATE_ID = 723463;
const PAYMENT_NOTICE_TEMPLATE_ID = 279643;
/** قالب‌های تغییر موبایل و رمز فروشگاه؛ متغیر env در صورت وجود جایگزینشان می‌شود */
const PHONE_CHANGE_OTP_TEMPLATE_ID = 672582;
const PHONE_CHANGE_NOTICE_TEMPLATE_ID = 195588;
const STORE_PASSWORD_OTP_TEMPLATE_ID = 403664;

interface SmsParameter {
  name: string;
  value: string;
}

const VERIFY_LIMIT = 25;
const graphemes = new Intl.Segmenter('fa', { granularity: 'grapheme' });

// Budget UTF-16 units conservatively, but never split a grapheme or end on a joiner.
function shortLabel(text: string, suffix = ''): string {
  const clean = text.trim().replace(/\s+/gu, ' ');
  if (clean.length + suffix.length <= VERIFY_LIMIT) return clean + suffix;
  const budget = VERIFY_LIMIT - suffix.length - 1;
  let prefix = '';
  for (const { segment } of graphemes.segment(clean)) {
    if (prefix.length + segment.length > budget) {
      // A Persian half-space is grouped with the preceding letter.
      const last = segment.replace(/\u200c+$/u, '');
      if (prefix.length + last.length <= budget) prefix += last;
      break;
    }
    prefix += segment;
  }
  return prefix.replace(/[\s\u200c\u200d]+$/u, '') + '…' + suffix;
}

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  constructor() {
    this.logger.log(`SMS mode: ${process.env.SMS_MODE || 'smsir'}`);
  }

  async sendOtp(phone: string, code: string): Promise<void> {
    await this.sendVerify(phone, LOGIN_TEMPLATE_ID, [
      { name: OTP_PARAMETER_NAME, value: code },
    ]);
  }

  async sendPhoneChangeOtp(
    phone: string,
    code: string,
    newPhone: string,
  ): Promise<void> {
    await this.sendVerify(
      phone,
      Number(process.env.SMSIR_PHONE_CHANGE_OTP_TEMPLATE_ID) ||
        PHONE_CHANGE_OTP_TEMPLATE_ID,
      [
        { name: 'CODE', value: code },
        { name: 'NEWPHONE', value: newPhone },
      ],
    );
  }

  /** Await provider acceptance; the phone-change outbox retries failures. */
  async sendPhoneChangeNotice(
    phone: string,
    oldPhone: string,
    newPhone: string,
    at: Date,
  ): Promise<void> {
    await this.sendVerify(
      phone,
      Number(process.env.SMSIR_PHONE_CHANGE_NOTICE_TEMPLATE_ID) ||
        PHONE_CHANGE_NOTICE_TEMPLATE_ID,
      [
        { name: 'OLDPHONE', value: oldPhone },
        { name: 'NEWPHONE', value: newPhone },
        { name: 'TIME', value: formatTehranTime(at) },
      ],
    );
  }

  /** کد تغییر رمز پنل فروشگاه — قالب `SMSIR_STORE_PASSWORD_OTP_TEMPLATE_ID` (پارامتر CODE) */
  async sendStorePasswordOtp(phone: string, code: string): Promise<void> {
    await this.sendVerify(
      phone,
      Number(process.env.SMSIR_STORE_PASSWORD_OTP_TEMPLATE_ID) ||
        STORE_PASSWORD_OTP_TEMPLATE_ID,
      [{ name: OTP_PARAMETER_NAME, value: code }],
    );
  }

  async sendPurchaseOtp(
    phone: string,
    code: string,
    purchase: { store: string; price: number; wallets: string[] },
  ): Promise<void> {
    await this.sendVerify(
      phone,
      PURCHASE_TEMPLATE_ID,
      [
        { name: 'CODE', value: code },
        { name: 'STORE', value: purchase.store },
        { name: 'PRICE', value: toRial(purchase.price) },
        { name: 'CURRENCY', value: 'ریال' },
        { name: 'WALLET', value: purchase.wallets.join('، ') },
      ],
      purchase.wallets,
    );
  }

  /**
   * لینک پرداخت باقی مبلغ خرید فروشگاهی با کارت (UPG). قالبش باید در پنل
   * sms.ir تعریف و شناسه‌اش در `SMSIR_PAYMENT_LINK_TEMPLATE_ID` گذاشته شود
   * (پارامترها: STORE، PRICE، LINK). بدون آن، پیامک ارسال نمی‌شود و فروشنده
   * باید لینک را شفاهی بگوید — پرداخت از اپ کارمند هم در دسترس است.
   */
  sendPaymentLink(
    phone: string,
    payment: { store: string; amount: number; link: string },
  ): void {
    const templateId = Number(process.env.SMSIR_PAYMENT_LINK_TEMPLATE_ID);
    if (!templateId && process.env.SMS_MODE !== 'console') {
      this.logger.warn(
        'SMSIR_PAYMENT_LINK_TEMPLATE_ID تنظیم نشده؛ لینک پرداخت پیامک نشد',
      );
      return;
    }
    this.notify(phone, templateId || 0, [
      { name: 'STORE', value: payment.store },
      { name: 'PRICE', value: `${toRial(payment.amount)} ریال` },
      { name: 'LINK', value: payment.link },
    ]);
  }

  /** «ورود به حساب شما انجام شد» — هشدار ورود؛ خطایش ورود را خراب نمی‌کند */
  sendLoginNotice(phone: string, at: Date): void {
    this.notify(phone, LOGIN_NOTICE_TEMPLATE_ID, [
      { name: 'TIME', value: formatTehranTime(at) },
    ]);
  }

  /**
   * «خرید شما ثبت شد» — یک پیامک برای هر کیف پولِ درگیر در خرید، تا مبلغ و
   * ماندهٔ همان کیف پول در یک قالب ثابت جا شود. بعد از commit صدا زده می‌شود.
   */
  sendPaymentNotices(
    phone: string,
    store: string,
    lines: { walletName: string; amount: number; remainingAfter: number }[],
  ): void {
    for (const line of lines) {
      this.notify(phone, PAYMENT_NOTICE_TEMPLATE_ID, [
        { name: 'STORE', value: store },
        // قالب #CURRENCY# ندارد؛ واحد همراه خودِ مقدار می‌رود
        { name: 'PRICE', value: `${toRial(line.amount)} ریال` },
        { name: 'WALLET', value: line.walletName },
        { name: 'BALANCE', value: `${toRial(line.remainingAfter)} ریال` },
      ]);
    }
  }

  /**
   * ارسال پیامک اطلاع‌رسانی بدون پترن (متن آزاد) به‌صورت غیرمسدودکننده.
   * خطای sms.ir فقط لاگ می‌شود و هرگز عملیات اصلی را شکست نمی‌دهد.
   */
  notifyPlainText(phone: string, messageText: string): void {
    const clean = sanitizeSmsText(messageText);
    if (!phone?.trim() || !clean)
      return this.logger.warn(
        !clean ? 'SMS skipped: empty text' : 'SMS skipped: missing phone',
      );
    this.sendPlainText(phone.trim(), clean).catch(() => undefined);
  }

  /**
   * ارسال اطلاع‌رسانی با قالب تأییدشده یا خط پیامک متن آزاد.
   */
  async sendPlainText(phone: string, messageText: string): Promise<void> {
    const clean = sanitizeSmsText(messageText);
    const mobile = phone?.trim();
    if (!mobile || !clean)
      return this.logger.warn(
        !mobile ? 'SMS skipped: missing phone' : 'SMS skipped: empty text',
      );

    if (process.env.SMS_MODE === 'console') {
      this.logger.warn('SMS skipped: SMS_MODE=console');
      return;
    }

    const apiKey = process.env.SMSIR_API_KEY?.trim();
    if (!apiKey) {
      this.logger.warn('SMSIR_API_KEY تنظیم نشده؛ پیامک اطلاع‌رسانی ارسال نشد');
      throw new ServiceUnavailableException('سرویس پیامک پیکربندی نشده است');
    }

    const templateId = Number(process.env.SMSIR_NOTIFY_TEMPLATE_ID);
    const name = process.env.SMSIR_NOTIFY_PARAM_NAME?.trim() || 'TEXT';
    const configured = Number.isSafeInteger(templateId) && templateId > 0;
    const parameter = { name, value: clean };
    // A whole notification cannot be shortened without losing transaction details.
    if (configured && clean.length > VERIFY_LIMIT)
      this.logParameter(templateId, parameter);
    const routes =
      configured && clean.length <= VERIFY_LIMIT
        ? ['verify', 'bulk']
        : ['bulk'];
    for (const route of routes) {
      const verify = route === 'verify';
      const body = verify
        ? { mobile, templateId, parameters: [parameter] }
        : {
            lineNumber: this.bulkLineNumber(),
            messageText: clean,
            mobiles: [mobile],
          };
      try {
        const response = await fetch(
          verify ? SMS_IR_VERIFY_URL : SMS_IR_BULK_URL,
          {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              'X-API-KEY': apiKey,
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
          },
        );

        const payload = (await response
          .json()
          .catch(() => null)) as SmsIrResponse | null;
        const status =
          typeof payload?.status === 'number'
            ? payload.status
            : 'invalid-response';
        const context = `HTTP=${response.status} status=${status}`;
        if (!response.ok || status !== SMS_IR_OK_STATUS) {
          if (verify) this.logParameter(templateId, parameter);
          else this.logger.warn(`sms.ir ${route} rejected ${context}`);
          // A timeout or unreadable response might represent an accepted message.
          if (
            verify &&
            response.status < 500 &&
            typeof status === 'number' &&
            status !== SMS_IR_OK_STATUS
          )
            continue;
          throw new ServiceUnavailableException('ارسال پیامک انجام نشد');
        }
        const data = payload?.data as {
          messageId?: unknown;
          packId?: unknown;
          messageIds?: unknown;
        } | null;
        const id =
          (Array.isArray(data?.messageIds) ? data.messageIds[0] : null) ??
          data?.messageId ??
          data?.packId;
        const safeId =
          (typeof id === 'string' || typeof id === 'number') &&
          /^[a-zA-Z0-9-]{1,64}$/.test(String(id)) &&
          !String(id).includes(apiKey) &&
          !String(id).includes(mobile.slice(-10))
            ? id
            : 'unavailable';
        this.logger.log(`sms.ir ${route} accepted ${context} id=${safeId}`);
        return;
      } catch (error) {
        if (error instanceof ServiceUnavailableException) throw error;
        this.logger.error(
          error instanceof Error && error.name === 'TimeoutError'
            ? `sms.ir ${route} timeout`
            : `sms.ir ${route} network failure`,
        );
        throw new ServiceUnavailableException(
          'ارسال پیامک انجام نشد؛ دوباره تلاش کنید',
        );
      }
    }
  }

  /**
   * ارسال پیامک آزمایشی بدون پترن توسط ادمین برای بررسی اتصال و خط ارسال sms.ir.
   * هیچ‌گاه کلید API را در پاسخ یا خطا برنمی‌گرداند.
   */
  async sendTestPlainText(phone: string): Promise<TestPlainTextSmsResult> {
    const mobile = phone?.trim();
    const lineNumber = this.bulkLineNumber();
    const clean = formatNotificationSms(
      'پیامک آزمایشی سامانه اطلاع‌رسانی با موفقیت ارسال شد.',
    );

    if (process.env.SMS_MODE === 'console') {
      this.logger.warn('SMS test skipped: SMS_MODE=console');
      return {
        ok: true,
        mode: 'console',
        lineNumber,
        message: 'در حالت آزمایشی فقط در لاگ ثبت شد',
      };
    }

    const apiKey = process.env.SMSIR_API_KEY?.trim();
    if (!apiKey) {
      this.logger.warn('SMSIR_API_KEY تنظیم نشده؛ پیامک آزمایشی ارسال نشد');
      return {
        ok: false,
        mode: 'smsir',
        lineNumber,
        message: 'کلید سرویس پیامک روی سرور تنظیم نشده است',
        providerStatus: null,
        providerMessage: 'SMSIR_API_KEY is not configured',
        httpStatus: null,
      };
    }

    const redact = (value: string): string =>
      apiKey ? value.split(apiKey).join('[redacted]') : value;

    try {
      const response = await fetch(SMS_IR_BULK_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-API-KEY': apiKey,
        },
        body: JSON.stringify({
          lineNumber,
          messageText: clean,
          mobiles: [mobile],
        }),
        signal: AbortSignal.timeout(10_000),
      });

      const rawText = await response.text();
      let payload: SmsIrResponse = {};
      if (rawText) {
        try {
          payload = JSON.parse(rawText) as SmsIrResponse;
        } catch {
          payload = { message: redact(rawText.slice(0, 200)) };
        }
      }

      const providerStatus =
        typeof payload.status === 'number' ? payload.status : null;
      const providerMessage =
        typeof payload.message === 'string' && payload.message.trim()
          ? redact(payload.message.trim())
          : `HTTP ${response.status}`;

      if (response.ok && payload.status === SMS_IR_OK_STATUS) {
        this.logger.log(
          `sms.ir accepted test bulk SMS on line ${lineNumber} (status=${providerStatus})`,
        );
        return {
          ok: true,
          mode: 'smsir',
          lineNumber,
          message: 'پیامک آزمایشی با موفقیت به سرویس پیامک تحویل داده شد',
          providerStatus,
          providerMessage,
          httpStatus: response.status,
        };
      }

      this.logger.warn(
        `sms.ir test bulk SMS rejected: HTTP ${response.status} / status ${providerStatus}`,
      );
      return {
        ok: false,
        mode: 'smsir',
        lineNumber,
        message: `خطای سرویس پیامک: ${providerMessage}`,
        providerStatus,
        providerMessage,
        httpStatus: response.status,
      };
    } catch (error) {
      const reason = redact(
        error instanceof Error ? error.message : 'خطای ناشناخته در اتصال',
      );
      this.logger.error('sms.ir test bulk SMS failed');
      return {
        ok: false,
        mode: 'smsir',
        lineNumber,
        message: 'ارتباط با سرویس پیامک برقرار نشد',
        providerStatus: null,
        providerMessage: reason,
        httpStatus: null,
      };
    }
  }

  private bulkLineNumber(): number {
    const raw = process.env.SMSIR_LINE_NUMBER?.trim();
    const parsed = raw ? Number(raw) : DEFAULT_SMS_IR_LINE_NUMBER;
    if (!raw || !Number.isSafeInteger(parsed) || parsed <= 0)
      this.logger.warn(
        'SMSIR_LINE_NUMBER missing or invalid: using default line',
      );
    return Number.isSafeInteger(parsed) && parsed > 0
      ? parsed
      : DEFAULT_SMS_IR_LINE_NUMBER;
  }

  /** ارسال بدون انتظار: پیامکِ اطلاع‌رسانی نباید درخواست اصلی را fail کند */
  notifyTourism(phone: string, notice: TourismNotice): void {
    const payload = verifyPayload(notice);
    if (!payload) {
      this.logger.warn('Invalid tourism SMS parameters');
      return;
    }
    this.notify(phone, payload.templateId, payload.parameters);
  }

  private notify(
    phone: string,
    templateId: number,
    parameters: SmsParameter[],
  ): void {
    // sendVerify خودش خطا را لاگ می‌کند
    this.sendVerify(phone, templateId, parameters).catch(() => undefined);
  }

  private logParameter(
    templateId: number,
    { name, value }: SmsParameter,
  ): void {
    const safeName = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)
      ? name
      : 'UNKNOWN';
    this.logger.warn(
      `template=${templateId} parameter=${safeName} length=${value.length}`,
    );
  }

  private async sendVerify(
    phone: string,
    templateId: number,
    input: SmsParameter[],
    wallets?: string[],
  ): Promise<void> {
    const parameters = input.map((parameter) => {
      const { name, value } = parameter;
      if (value.length <= VERIFY_LIMIT) return parameter;
      this.logParameter(templateId, parameter);
      if (name === 'WALLET' && wallets && wallets.length > 1) {
        return {
          name,
          value: shortLabel(wallets[0], ` + ${wallets.length - 1} مورد دیگر`),
        };
      }
      if (name === 'STORE' || name === 'WALLET')
        return { name, value: shortLabel(value) };
      return parameter;
    });
    if (process.env.SMS_MODE === 'console') {
      // Console mode still logs the exact template and every parameter length
      // so staging/QA can verify the 25-char Verify limit without sending.
      for (const parameter of parameters) {
        if (parameter.value.length > VERIFY_LIMIT)
          this.logParameter(templateId, parameter);
        else
          this.logger.log(
            `SMS console: template=${templateId} parameter=${/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(parameter.name) ? parameter.name : 'UNKNOWN'} length=${parameter.value.length}`,
          );
      }
      return;
    }

    const apiKey = process.env.SMSIR_API_KEY;
    if (!apiKey || !Number.isSafeInteger(templateId) || templateId <= 0) {
      throw new ServiceUnavailableException('سرویس پیامک پیکربندی نشده است');
    }

    try {
      const response = await fetch(SMS_IR_VERIFY_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          mobile: phone,
          templateId,
          parameters,
        }),
        signal: AbortSignal.timeout(10_000),
      });

      const payload = (await response.json()) as SmsIrResponse;
      if (!response.ok || payload.status !== SMS_IR_OK_STATUS) {
        // Provider errors can echo personal values and may omit the failing field.
        for (const parameter of parameters)
          this.logParameter(templateId, parameter);
        throw new ServiceUnavailableException('ارسال پیامک انجام نشد');
      }
      this.logger.log(
        `sms.ir accepted template ${templateId}; delivery to the handset is not confirmed`,
      );
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.error(`sms.ir verify failed template=${templateId}`);
      throw new ServiceUnavailableException(
        'ارسال پیامک انجام نشد؛ دوباره تلاش کنید',
      );
    }
  }
}

/** مبالغ سامانه ریال‌اند؛ فقط جداکنندهٔ هزارگان اضافه می‌شود */
function toRial(rial: number): string {
  return rial.toLocaleString('en-US');
}

/** مثلاً `1405/07/20 ساعت 14:35` — تقویم شمسی، به وقت تهران */
function formatTehranTime(at: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}/${parts.month}/${parts.day} ساعت ${parts.hour}:${parts.minute}`;
}
