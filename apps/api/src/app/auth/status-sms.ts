import type { SmsService } from './sms.service';

export function formatSmsRial(amount: bigint | number): string {
  return Number(amount).toLocaleString('en-US');
}

/**
 * پاک‌سازی نهایی متن پیامک: نام هیچ تأمین‌کننده یا درگاهی هرگز نباید
 * به دست کارمند برسد.
 */
export function sanitizeSmsText(text: string): string {
  return text
    .replace(/هتل[‌\s]*یار/g, 'هتل')
    .replace(/اقامت[‌\s]*(۲۴|24|٢٤)/g, 'هتل')
    .replace(/hotel\s*yar/gi, 'هتل')
    .replace(/world\s*gds/gi, 'هتل')
    .replace(/eghamat\s*(24)?/gi, 'هتل')
    .replace(/grs\s*channel/gi, 'هتل')
    .replace(/\bgrs\b/gi, 'هتل')
    .replace(/درگاه\s*(پرداخت\s*)?(تومن|تومان)/g, 'درگاه پرداخت')
    .replace(/تومن/g, 'درگاه پرداخت')
    .replace(/toman\s*pay/gi, 'درگاه پرداخت')
    .replace(/\btoman\b/gi, 'درگاه پرداخت')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function formatNotificationSms(body: string): string {
  const clean = sanitizeSmsText(body.replace(/[\r\n]+/g, ' '));
  return `سامانه صنعت پی\n${clean}\nجهان صنعت پویا\nلغو 11`;
}

export function hotelConfirmedSms(params: {
  hotelName: string;
  referenceNo: string;
  amount: bigint | number;
  saving?: bigint | number;
}): string {
  const base = `رزرو هتل «${params.hotelName}» (پیگیری ${params.referenceNo}) به مبلغ ${formatSmsRial(params.amount)} ریال با موفقیت قطعی شد.`;
  const saving = BigInt(params.saving ?? 0);
  if (saving > 0n) {
    return formatNotificationSms(
      `${base} مابه‌التفاوت ${formatSmsRial(saving)} ریال به کیف پول شما برگشت.`,
    );
  }
  return formatNotificationSms(base);
}

export function hotelPendingSms(params: {
  hotelName: string;
  referenceNo: string;
  amount: bigint | number;
  saving?: bigint | number;
}): string {
  const base = `درخواست رزرو هتل «${params.hotelName}» (پیگیری ${params.referenceNo}) به مبلغ ${formatSmsRial(params.amount)} ریال ثبت شد و در انتظار تأیید هتل است.`;
  const saving = BigInt(params.saving ?? 0);
  if (saving > 0n) {
    return formatNotificationSms(
      `${base} مابه‌التفاوت ${formatSmsRial(saving)} ریال به کیف پول شما برگشت.`,
    );
  }
  return formatNotificationSms(base);
}

export function hotelOfflineConfirmedSms(params: {
  hotelName: string;
  referenceNo: string;
}): string {
  return formatNotificationSms(
    `رزرو هتل «${params.hotelName}» (پیگیری ${params.referenceNo}) از سوی هتل تأیید و قطعی شد.`,
  );
}

export function hotelCancelRequestedSms(params: {
  hotelName: string;
  referenceNo: string;
}): string {
  return formatNotificationSms(
    `درخواست کنسلی رزرو هتل «${params.hotelName}» (پیگیری ${params.referenceNo}) ثبت شد و در دست بررسی است.`,
  );
}

export function hotelCancelRejectedSms(params: {
  hotelName: string;
  referenceNo: string;
}): string {
  return formatNotificationSms(
    `درخواست کنسلی رزرو هتل «${params.hotelName}» (پیگیری ${params.referenceNo}) تأیید نشد و رزرو شما همچنان قطعی است.`,
  );
}

export function hotelCanceledOrRejectedSms(params: {
  hotelName: string;
  referenceNo: string;
  status: 'CANCELED' | 'REJECTED';
  refunded: bigint | number;
}): string {
  const refunded = BigInt(params.refunded);
  const action =
    params.status === 'REJECTED'
      ? `درخواست رزرو هتل «${params.hotelName}» (پیگیری ${params.referenceNo}) از سمت هتل رد شد`
      : `رزرو هتل «${params.hotelName}» (پیگیری ${params.referenceNo}) لغو شد`;
  if (refunded > 0n) {
    return formatNotificationSms(
      `${action} و مبلغ ${formatSmsRial(refunded)} ریال به کیف پول شما برگشت.`,
    );
  }
  return formatNotificationSms(`${action}.`);
}

export function flightConfirmedSms(params: {
  referenceNo: string;
  amount: bigint | number;
}): string {
  return formatNotificationSms(
    `بلیت پرواز شما (پیگیری ${params.referenceNo}) به مبلغ ${formatSmsRial(params.amount)} ریال با موفقیت صادر شد.`,
  );
}

export function flightReviewSms(params: { referenceNo: string }): string {
  return formatNotificationSms(
    `رزرو پرواز شما (پیگیری ${params.referenceNo}) ثبت شده و در حال بررسی و استعلام نهایی است.`,
  );
}

export function flightRejectedRefundSms(params: {
  referenceNo: string;
  amount: bigint | number;
}): string {
  return formatNotificationSms(
    `رزرو پرواز شما (پیگیری ${params.referenceNo}) لغو شد و مبلغ ${formatSmsRial(params.amount)} ریال به کیف پول شما برگشت.`,
  );
}

export function flightPriceDiffRefundSms(params: {
  referenceNo: string;
  amount: bigint | number;
}): string {
  return formatNotificationSms(
    `مابه‌التفاوت کاهش قیمت پرواز (پیگیری ${params.referenceNo}) به مبلغ ${formatSmsRial(params.amount)} ریال به کیف پول شما برگشت.`,
  );
}

export function walletRefundSms(params: {
  purpose: string;
  amount: bigint | number;
}): string {
  const amount = formatSmsRial(params.amount);
  if (params.purpose === 'HOTEL') {
    return formatNotificationSms(
      `رزرو هتل نهایی نشد و مبلغ ${amount} ریال به کیف پول شما برگشت.`,
    );
  }
  if (params.purpose === 'FLIGHT') {
    return formatNotificationSms(
      `صدور بلیت پرواز انجام نشد و مبلغ ${amount} ریال به کیف پول شما برگشت.`,
    );
  }
  return `صنعت‌پی: پرداخت نهایی نشد و مبلغ ${amount} ریال به کیف پول شما برگشت.`;
}

export function lateGatewayWalletCreditSms(params: {
  purpose?: string;
  amount: bigint | number;
}): string {
  const body = `پرداخت کارتی شما پس از پایان مهلت سفارش تأیید شد و مبلغ ${formatSmsRial(params.amount)} ریال به کیف پول شخصی شما برگشت.`;
  return params.purpose === 'HOTEL' || params.purpose === 'FLIGHT'
    ? formatNotificationSms(body)
    : `صنعت‌پی: ${body}`;
}

export function cardPayoutRequestedSms(params: {
  amount: bigint | number;
}): string {
  return `صنعت‌پی: درخواست واریز مبلغ ${formatSmsRial(params.amount)} ریال به کارت بانکی شما ثبت شد و در حال انجام است.`;
}

export function cardPayoutSucceededSms(params: {
  amount: bigint | number;
}): string {
  return `صنعت‌پی: مبلغ ${formatSmsRial(params.amount)} ریال با موفقیت به کارت بانکی شما واریز شد.`;
}

export function cardPayoutCreditedBackSms(params: {
  amount: bigint | number;
}): string {
  return `صنعت‌پی: واریز مبلغ ${formatSmsRial(params.amount)} ریال به کارت بانکی انجام نشد و کل مبلغ به کیف پول شخصی شما برگشت.`;
}

interface EmployeePhoneLookup {
  employee?: {
    findUnique(args: {
      where: { id: string };
      select: { phone: true };
    }): Promise<{ phone: string | null } | null>;
  };
}

/**
 * ارسال بهترین‌تلاش (best-effort) پیامک اطلاع‌رسانی به کارمند:
 * هرگز خطا پرتاب نمی‌کند و عملیات اصلی را مختل یا rollback نمی‌کند.
 */
export function notifyEmployeeSms(
  prisma: EmployeePhoneLookup,
  sms: SmsService | undefined,
  employeeId: string,
  messageText: string | import('./tourism-sms').TourismNotice,
): void {
  if (!sms || !employeeId || !prisma.employee?.findUnique) {
    console.warn('SMS skipped: missing service or employee lookup');
    return;
  }
  void prisma.employee
    .findUnique({ where: { id: employeeId }, select: { phone: true } })
    .then((employee) => {
      const phone = employee?.phone?.trim();
      if (!phone) {
        console.warn('SMS skipped: missing employee phone');
        return;
      }
      if (typeof messageText === 'string')
        sms.notifyPlainText(phone, messageText);
      else sms.notifyTourism(phone, messageText);
    })
    .catch(() => console.warn('SMS employee lookup or dispatch failed'));
}
