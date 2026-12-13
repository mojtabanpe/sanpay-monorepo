import { Request } from 'express';

/** دامنه‌های production وقتی EMPLOYEE_HOSTS روی API ست نشده (همان پیش‌فرض gateway). */
const PRODUCTION_EMPLOYEE_HOSTS = [
  'sanpayco.com',
  'www.sanpayco.com',
  'sanpai.ir',
  'www.sanpai.ir',
];

const LOCAL_EMPLOYEE_HOSTS = ['localhost', '127.0.0.1'];

/**
 * تومن callback را روی apex ثبت کرده؛ www را به دامنهٔ متناظر نگه می‌داریم.
 */
const WWW_TO_APEX: Record<string, string> = {
  'www.sanpayco.com': 'sanpayco.com',
  'www.sanpai.ir': 'sanpai.ir',
};

/** نام‌های مجاز Host اپ کارمند — از env یا پیش‌فرض محیط. */
export function employeeHostAllowlist(): Set<string> {
  const raw = process.env.EMPLOYEE_HOSTS?.trim();
  if (raw) {
    return new Set(
      raw
        .split(/\s+/)
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean),
    );
  }
  const hosts =
    process.env.NODE_ENV === 'production'
      ? PRODUCTION_EMPLOYEE_HOSTS
      : LOCAL_EMPLOYEE_HOSTS;
  return new Set(hosts);
}

export function canonicalEmployeeHost(host: string): string {
  const lower = host.toLowerCase();
  return WWW_TO_APEX[lower] ?? lower;
}

/**
 * فقط `Host` درخواست — همان چیزی که nginx با `proxy_set_header Host $host`
 * می‌فرستد. به `X-Forwarded-Host` / `X-Forwarded-Proto` اعتماد نمی‌شود
 * (در gateway معمولاً proto داخلی http است).
 */
function hostFromRequest(request: Request): string | null {
  const raw = request.headers.host;
  if (!raw || typeof raw !== 'string') return null;
  const bare = raw.split(':')[0].trim().toLowerCase();
  if (!bare || !employeeHostAllowlist().has(bare)) return null;
  return canonicalEmployeeHost(bare);
}

function publicProtoForHost(host: string): 'http' | 'https' {
  return LOCAL_EMPLOYEE_HOSTS.includes(host) ? 'http' : 'https';
}

/**
 * دامنهٔ مبدأ خرید از روی درخواست HTTP — فقط Host مجاز.
 * هدر Origin یا forwarded دلخواه کاربر نادیده گرفته می‌شوند.
 */
export function employeePublicOriginFromRequest(
  request: Request,
): string | null {
  const host = hostFromRequest(request);
  if (!host) return null;
  return `${publicProtoForHost(host)}://${host}`;
}

/** پیش‌فرض وقتی روی intent دامنه‌ای ذخیره نشده (dev، cron، intentهای قدیمی). */
export function defaultUpgPublicUrl(): string {
  return (process.env.UPG_PUBLIC_URL || 'http://localhost:6200').replace(
    /\/+$/,
    '',
  );
}

function normalizeOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    const bare = url.hostname.toLowerCase();
    if (!employeeHostAllowlist().has(bare)) return null;
    if (url.pathname !== '/' && url.pathname !== '') return null;
    if (url.search || url.hash) return null;
    const host = canonicalEmployeeHost(bare);
    const proto = publicProtoForHost(host);
    return `${proto}://${host}`;
  } catch {
    return null;
  }
}

/** آدرس عمومی برای callback و بازگشت کاربر — اول دامنهٔ ذخیره‌شده روی intent. */
export function publicUrlForIntent(intent: {
  publicOrigin?: string | null;
}): string {
  const stored = intent.publicOrigin?.trim();
  if (stored) {
    const normalized = normalizeOrigin(stored);
    if (normalized) return normalized;
  }
  return defaultUpgPublicUrl();
}

/** اعتبارسنجی آدرس callback درگاه (mock و امنیت). */
export function isAllowedUpgCallbackUrl(callbackUrl: string): boolean {
  try {
    const url = new URL(callbackUrl);
    const bare = url.hostname.toLowerCase();
    if (!employeeHostAllowlist().has(bare)) return false;
    const base = normalizeOrigin(url.origin);
    if (!base) return false;
    return (
      callbackUrl.startsWith(`${base}/api/upg/callback/`) &&
      /^\/api\/upg\/callback\/[^/]+$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function normalizeEmployeePublicOrigin(
  origin: string | null | undefined,
): string | null {
  if (!origin?.trim()) return null;
  return normalizeOrigin(origin.trim());
}