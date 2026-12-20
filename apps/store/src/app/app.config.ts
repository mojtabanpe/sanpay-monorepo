import { WebMonitor } from '@sanpay/monitor';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  ErrorHandler,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, withInMemoryScrolling } from '@angular/router';
import { providePersianDates } from '@sanpay/dates';
import { appRoutes } from './app.routes';
import { authInterceptor } from './core/auth.interceptor';

export const monitor = new WebMonitor('store');
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useValue: monitor },
    // بدون این، تعویض مسیر اسکرول را همان‌جا رها می‌کند
    provideRouter(
      appRoutes,
      withInMemoryScrolling({
        scrollPositionRestoration: 'enabled',
        anchorScrolling: 'enabled',
      }),
    ),
    provideHttpClient(withInterceptors([authInterceptor])),
    // تقویم جلالی برای hlm-date-picker (فیلتر تاریخ گزارش)
    providePersianDates(),
  ],
};
