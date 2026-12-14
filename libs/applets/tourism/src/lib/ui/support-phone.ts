import { InjectionToken } from '@angular/core';
import { DEFAULT_SUPPORT_PHONE } from '@sanpay/models';

/** «تلفن پیگیری» روی کارت رزرو؛ اپ میزبان می‌تواند با provide عوضش کند */
export const TOURISM_SUPPORT_PHONE = new InjectionToken<string>(
  'TOURISM_SUPPORT_PHONE',
  { providedIn: 'root', factory: () => DEFAULT_SUPPORT_PHONE },
);
