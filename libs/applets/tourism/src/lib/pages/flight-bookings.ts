import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  FlightAirport,
  FlightBookingReceipt,
  FlightBookingStatus,
  FLIGHT_CANCEL_DELAY_MESSAGE,
  FLIGHT_CANCEL_DELAY_MS,
  airlineName,
} from '@sanpay/models';
import { HlmBadgeImports } from '@sanpay/ui/badge';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmSkeletonImports } from '@sanpay/ui/skeleton';
import { firstValueFrom } from 'rxjs';
import { FlightsService } from '../data-access/flights.service';
import { saveBlob } from '../data-access/pdf-download';
import { jalaliLong, toman } from '../format';

@Component({
  selector: 'tourism-flight-bookings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    HlmBadgeImports,
    HlmButtonImports,
    HlmCardImports,
    HlmSkeletonImports,
  ],
  templateUrl: './flight-bookings.html',
})
export class FlightBookingsPage {
  private readonly api = inject(FlightsService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly bookings = signal<FlightBookingReceipt[]>([]);
  protected readonly airports = signal<FlightAirport[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);
  /** شناسهٔ رزروی که بلیتش در حال دریافت است */
  protected readonly downloading = signal<string | null>(null);
  protected readonly downloadError = signal<string | null>(null);
  private loadingRequest = false;

  private readonly now = signal(Date.now());
  protected readonly delayMessage = FLIGHT_CANCEL_DELAY_MESSAGE;

  constructor() {
    void this.load();
    const timer = setInterval(() => {
      this.now.set(Date.now());
      if (
        this.bookings().some(
          (booking) =>
            booking.status === 'PROCESSING' ||
            booking.status === 'REVIEW' ||
            (booking.status === 'CANCEL_REQUESTED' &&
              !!booking.cancelRequest?.autoUpdate),
        )
      )
        void this.load(false);
    }, 10000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
  }

  /** Same rule as hotels: cancel unlocks 15 minutes after booking. */
  protected waitingForCancel(booking: FlightBookingReceipt): boolean {
    return (
      this.now() < Date.parse(booking.createdAt) + FLIGHT_CANCEL_DELAY_MS
    );
  }

  protected async load(showLoading = true): Promise<void> {
    if (this.loadingRequest) return;
    this.loadingRequest = true;
    if (showLoading) this.loading.set(true);
    this.error.set(false);
    try {
      const [bookings, airports] = await Promise.all([
        firstValueFrom(this.api.bookings()),
        firstValueFrom(this.api.airports()).catch(() => []),
      ]);
      this.bookings.set(bookings);
      this.airports.set(airports);
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
      this.loadingRequest = false;
    }
  }

  protected readonly requesting = signal(false);
  protected readonly requestError = signal('');
  protected async requestCancellation(id: string, note: string) {
    if (this.requesting()) return;
    this.requesting.set(true);
    this.requestError.set('');
    try {
      await firstValueFrom(this.api.requestCancellation(id, note));
      await this.load(false);
    } catch {
      this.requestError.set(id);
    } finally {
      this.requesting.set(false);
    }
  }

  protected readonly deciding = signal(false);
  protected readonly decideError = signal('');
  /** پذیرش یا انصراف از جریمهٔ کنسلی */
  protected async decideCancellation(
    booking: FlightBookingReceipt,
    accept: boolean,
  ) {
    const request = booking.cancelRequest;
    if (this.deciding() || !request?.penalty || !request.createdAt) return;
    this.deciding.set(true);
    this.decideError.set('');
    try {
      await firstValueFrom(
        this.api.cancelDecision(
          booking.id,
          accept,
          request.penalty,
          request.createdAt,
        ),
      );
      await this.load(false);
    } catch {
      this.decideError.set(booking.id);
    } finally {
      this.deciding.set(false);
    }
  }

  protected async downloadTicket(booking: FlightBookingReceipt): Promise<void> {
    if (this.downloading()) return;
    this.downloading.set(booking.id);
    this.downloadError.set(null);
    try {
      const pdf = await firstValueFrom(this.api.ticket(booking.id));
      saveBlob(
        pdf,
        `sanpay-ticket-${booking.confirmationCode || booking.id}.pdf`,
      );
    } catch {
      this.downloadError.set(booking.id);
    } finally {
      this.downloading.set(null);
    }
  }

  protected readonly airline = airlineName;
  protected airportName(iata: string): string {
    return (
      this.airports().find((airport) => airport.iata === iata)?.name ?? iata
    );
  }

  protected statusLabel(status: FlightBookingStatus): string {
    return {
      AWAITING_PAYMENT: 'در انتظار پرداخت',
      EXPIRED: 'پرداخت نشد',
      CONFIRMED: 'رزرو قطعی',
      PROCESSING: 'در حال صدور',
      REVIEW: 'در انتظار بررسی',
      REJECTED: 'رزرو ناموفق',
      CANCEL_REQUESTED: 'در حال کنسل شدن',
      CANCELED: 'کنسل شد',
    }[status];
  }

  protected statusVariant(
    status: FlightBookingStatus,
  ): 'default' | 'secondary' {
    return status === 'CONFIRMED' ? 'default' : 'secondary';
  }

  protected readonly money = toman;
  protected readonly dateLabel = jalaliLong;
}
