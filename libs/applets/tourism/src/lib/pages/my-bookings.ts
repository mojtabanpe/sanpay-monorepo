import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BookingReceipt, BookingStatus, supportTelHref } from '@sanpay/models';
import { HlmBadgeImports } from '@sanpay/ui/badge';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmSkeletonImports } from '@sanpay/ui/skeleton';
import { firstValueFrom } from 'rxjs';
import { saveBlob } from '../data-access/pdf-download';
import { TourismService } from '../data-access/tourism.service';
import { TOURISM_SUPPORT_PHONE } from '../ui/support-phone';
import { faNumber, jalali, toman } from '../format';

const STATUS_LABELS: Record<BookingStatus, string> = {
  // در فهرست نمی‌آید (API رزروهای پرداخت‌نشده را برنمی‌گرداند)؛ برای کامل‌بودن نوع
  AWAITING_PAYMENT: 'در انتظار پرداخت',
  CONFIRMED: 'قطعی',
  // HOLD در عمل به کارمند نمی‌رسد — رزرو در همان درخواست نهایی می‌شود — ولی
  // اگر رکوردی نیمه‌کاره مانده باشد باید برچسب صادقانه‌ای داشته باشد
  HOLD: 'در حال نهایی‌سازی',
  PENDING: 'در انتظار تأیید',
  CANCELING: 'در انتظار تأیید لغو',
  MODIFYING: 'در انتظار تأیید تغییر',
  REJECTED: 'رد شده',
  CANCELED: 'لغو شده',
};

@Component({
  selector: 'tourism-my-bookings',
  imports: [
    RouterLink,
    HlmBadgeImports,
    HlmButtonImports,
    HlmCardImports,
    HlmSkeletonImports,
  ],
  templateUrl: './my-bookings.html',
})
export class MyBookingsPage {
  private readonly tourism = inject(TourismService);

  protected readonly bookings = signal<BookingReceipt[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);
  protected readonly supportPhone = inject(TOURISM_SUPPORT_PHONE);
  protected readonly supportTel = supportTelHref(this.supportPhone);
  /** شناسهٔ رزروی که واچرش در حال دریافت است */
  protected readonly downloading = signal<string | null>(null);
  protected readonly downloadError = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(false);
    try {
      this.bookings.set(await firstValueFrom(this.tourism.myBookings()));
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected async downloadVoucher(booking: BookingReceipt): Promise<void> {
    if (this.downloading()) return;
    this.downloading.set(booking.id);
    this.downloadError.set(null);
    try {
      const pdf = await firstValueFrom(this.tourism.hotelVoucher(booking.id));
      saveBlob(pdf, `sanpay-voucher-${booking.referenceNo}.pdf`);
    } catch {
      this.downloadError.set(booking.id);
    } finally {
      this.downloading.set(null);
    }
  }

  protected statusLabel(status: BookingStatus): string {
    return STATUS_LABELS[status];
  }

  /** رزرو قطعی سبز، در انتظار کهربایی، بقیه خنثی */
  protected statusVariant(status: BookingStatus): 'default' | 'secondary' {
    return status === 'CONFIRMED' ? 'default' : 'secondary';
  }

  protected readonly toman = toman;
  protected readonly count = faNumber;
  protected readonly jalali = jalali;
}
