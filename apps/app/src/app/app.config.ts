import { WebMonitor } from '@sanpay/monitor';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  ErrorHandler,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import {
  provideRouter,
  withInMemoryScrolling,
  withViewTransitions,
} from '@angular/router';
import { appRoutes } from './app.routes';
import { authInterceptor } from '@sanpay/applets/auth';
import { providePersianDates } from '@sanpay/dates';

export const monitor = new WebMonitor('employee');
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useValue: monitor },
    // بدون این، انگولار موقع تعویض مسیر اسکرول را دست نمی‌زند و صفحهٔ جدید از
    // وسط باز می‌شود. `enabled` (نه `top`) یعنی در back/forward موقعیت قبلی
    // برمی‌گردد و فقط ناوبری تازه به بالا می‌رود.
    provideRouter(
      appRoutes,
      withInMemoryScrolling({
        scrollPositionRestoration: 'enabled',
        anchorScrolling: 'enabled',
      }),
      // جابه‌جایی نرم بین صفحه‌ها؛ انیمیشنش در glass.css است. اولین بارگذاری
      // بی‌انیمیشن است تا اسپلش مستقیم به صفحه برسد.
      withViewTransitions({ skipInitialTransition: true }),
    ),
    provideHttpClient(withInterceptors([authInterceptor])),
    // تقویم شمسی برای هر hlm-calendar / hlm-date-picker در اپ و اپلت‌ها
    providePersianDates(),
  ],
};
