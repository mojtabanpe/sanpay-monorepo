import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  computed,
  effect,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  BookingReceipt,
  BookingStatus,
  HOTEL_CANCEL_DELAY_MS,
  HOTEL_CANCEL_DELAY_MESSAGE,
  supportTelHref,
} from '@sanpay/models';
import { HlmBadgeImports } from '@sanpay/ui/badge';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmAlertImports } from '@sanpay/ui/alert';
import { HlmSheetImports } from '@sanpay/ui/sheet';
import { HlmSkeletonImports } from '@sanpay/ui/skeleton';
import { EMPTY, catchError, exhaustMap, firstValueFrom, timer } from 'rxjs';
import { saveBlob } from '../data-access/pdf-download';
import { TourismService } from '../data-access/tourism.service';
import { TOURISM_SUPPORT_PHONE } from '../ui/support-phone';
import { faNumber, jalali, toman } from '../format';

/** امروزِ تهران به‌صورت `YYYY-MM-DD` — هم‌قاعده با سرور */
function tehranToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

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
  // کارمند کنسلی خواسته و پشتیبانی با هتل هماهنگ می‌کند
  CANCEL_REQUESTED: 'در حال کنسل شدن',
  REJECTED: 'رد شده',
  CANCELED: 'کنسل شد',
};

@Component({
  selector: 'tourism-my-bookings',
  imports: [
    RouterLink,
    HlmBadgeImports,
    HlmButtonImports,
    HlmCardImports,
    HlmAlertImports,
    HlmSheetImports,
    HlmSkeletonImports,
  ],
  templateUrl: './my-bookings.html',
})
export class MyBookingsPage {
  private readonly destroyRef = inject(DestroyRef);
  private readonly tourism = inject(TourismService);

  protected readonly bookings = signal<BookingReceipt[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);
  protected readonly supportPhone = inject(TOURISM_SUPPORT_PHONE);
  protected readonly supportTel = supportTelHref(this.supportPhone);
  /** شناسهٔ رزروی که رسیدش در حال دریافت است */
  protected readonly downloading = signal<string | null>(null);
  protected readonly downloadError = signal<string | null>(null);

  /** رزروی که پنجرهٔ «مطمئنید؟» برایش باز است */
  protected readonly cancelTarget = signal<BookingReceipt | null>(null);
  protected readonly canceling = signal(false);
  protected readonly cancelError = signal<string | null>(null);
  protected readonly sheetOpen = computed(() => this.cancelTarget() !== null);

  protected readonly busy = signal(new Set<string>());
  protected readonly refreshErrors = signal(new Set<string>());

  protected readonly delayMessage = HOTEL_CANCEL_DELAY_MESSAGE;
  private readonly now = signal(Date.now());

  protected waitingForCancel(booking: BookingReceipt): boolean {
    return this.now() < Date.parse(booking.createdAt) + HOTEL_CANCEL_DELAY_MS;
  }

  constructor() {
    // A quote can arrive after the initial response. Only read the
    // employee list, never repeat a cancellation or a decision.
    effect((onCleanup) => {
      if (this.canceling() || this.loading()) return;
      const pending = this.bookings().filter(
        (b) => b.status === 'CANCEL_REQUESTED' && b.cancelRequest?.autoUpdate,
      );
      if (!pending.length) return;
      const poll = timer(15_000, 15_000)
        .pipe(
          exhaustMap(() =>
            this.tourism.myBookings().pipe(catchError(() => EMPTY)),
          ),
        )
        .subscribe((latest) => {
          if (this.canceling() || this.loading()) return;
          this.bookings.update((rows) =>
            rows.map((row) =>
              pending.includes(row)
                ? (latest.find((item) => item.id === row.id) ?? row)
                : row,
            ),
          );
        });
      onCleanup(() => poll.unsubscribe());
    });

    // Wake only at the next eligibility boundary, including after a list refresh.
    effect((onCleanup) => {
      const bookings = this.bookings();
      let timer: ReturnType<typeof setTimeout>;
      const update = () => {
        const now = Date.now();
        this.now.set(now);
        let next = Infinity;
        for (const booking of bookings) {
          if (booking.status !== 'CONFIRMED') continue;
          const unlock = Date.parse(booking.createdAt) + HOTEL_CANCEL_DELAY_MS;
          if (unlock > now) next = Math.min(next, unlock);
        }
        if (Number.isFinite(next)) timer = setTimeout(update, next - now);
      };
      update();
      onCleanup(() => clearTimeout(timer));
    });

    void this.load().then(async () => {
      for (const booking of this.bookings()) {
        if (this.destroyRef.destroyed) break;
        if (booking.status === 'PENDING' && booking.providerReserveId)
          await this.refresh(booking.id);
      }
    });
  }

  protected async refresh(id: string) {
    if (this.busy().has(id)) return;
    this.busy.update((ids) => new Set(ids).add(id));
    this.refreshErrors.update((ids) => without(ids, id));
    let delay = 60;
    try {
      const result = await firstValueFrom(this.tourism.refreshBooking(id));
      delay = result.retryAfter;
      if (result.unavailable)
        this.refreshErrors.update((ids) => new Set(ids).add(id));
      if (!result.reload && !result.changed) return;
      const latest = await firstValueFrom(this.tourism.myBookings());
      this.bookings.update((rows) =>
        rows.map((row) =>
          row.id === id ? (latest.find((item) => item.id === id) ?? row) : row,
        ),
      );
    } catch {
      this.refreshErrors.update((ids) => new Set(ids).add(id));
    } finally {
      if (!this.destroyRef.destroyed) {
        const timer = setTimeout(() => {
          this.busy.update((ids) => without(ids, id));
          unregister();
        }, delay * 1000);
        const unregister = this.destroyRef.onDestroy(() => clearTimeout(timer));
      }
    }
  }

  /** دکمهٔ «کنسل» فقط برای رزرو قطعی‌ای که تاریخ ورودش نگذشته */
  protected canCancel(booking: BookingReceipt): boolean {
    return booking.status === 'CONFIRMED' && booking.checkin >= tehranToday();
  }

  /** درخواست قبلی که پشتیبانی رد کرده — رزرو قطعی مانده */
  protected cancelVoided(booking: BookingReceipt): boolean {
    return (
      booking.status === 'CONFIRMED' &&
      booking.cancelRequest?.status === 'REJECTED'
    );
  }

  protected askCancel(booking: BookingReceipt): void {
    if (this.waitingForCancel(booking)) return;
    this.cancelError.set(null);
    this.cancelTarget.set(booking);
  }

  protected onSheetState(state: string): void {
    if (state === 'closed' && !this.canceling()) this.cancelTarget.set(null);
  }

  protected readonly decisionError = signal('');
  protected async decideCancel(booking: BookingReceipt, accept: boolean) {
    const req = booking.cancelRequest;
    if (this.canceling() || req?.penalty == null) return;
    this.canceling.set(true);
    this.decisionError.set('');
    try {
      await firstValueFrom(
        this.tourism.decideCancel(
          booking.id,
          accept,
          req.penalty,
          req.createdAt,
        ),
      );
    } catch {
      this.decisionError.set(booking.id);
    } finally {
      this.canceling.set(false);
      await this.load();
    }
  }

  protected async confirmCancel(): Promise<void> {
    const booking = this.cancelTarget();
    if (!booking || this.canceling()) return;
    this.canceling.set(true);
    this.cancelError.set(null);
    try {
      const request = await firstValueFrom(
        this.tourism.requestCancel(booking.id),
      );
      this.bookings.update((list) =>
        list.map((b) =>
          b.id === booking.id
            ? { ...b, status: 'CANCEL_REQUESTED', cancelRequest: request }
            : b,
        ),
      );
      this.canceling.set(false);
      this.cancelTarget.set(null);
      if (request.status !== 'PENDING') await this.load();
    } catch (e) {
      const message =
        e instanceof HttpErrorResponse && typeof e.error?.message === 'string'
          ? e.error.message
          : 'ثبت درخواست کنسلی ناموفق بود. دوباره تلاش کنید.';
      this.cancelError.set(message);
      this.canceling.set(false);
    }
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
      saveBlob(pdf, `sanpay-receipt-${booking.referenceNo}.pdf`);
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

function without(ids: Set<string>, id: string) {
  const next = new Set(ids);
  next.delete(id);
  return next;
}
