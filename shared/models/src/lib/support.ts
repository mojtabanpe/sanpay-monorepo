/** شمارهٔ پیش‌فرض پشتیبانی/پیگیری رزرو؛ در اپ با توکن TOURISM_SUPPORT_PHONE و در API با SUPPORT_PHONE قابل تغییر است */
export const DEFAULT_SUPPORT_PHONE = '09131786770';

/** «09131786770» → «tel:+989131786770»؛ شمارهٔ ثابت/دیگر بدون تغییر در tel: می‌آید */
export function supportTelHref(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return /^09\d{9}$/.test(digits)
    ? `tel:+98${digits.slice(1)}`
    : `tel:${digits}`;
}
