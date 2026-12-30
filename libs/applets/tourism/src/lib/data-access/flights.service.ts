import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  FlightAirport,
  FlightBookingInput,
  FlightBookingReceipt,
  FlightOffer,
  FlightQuote,
  FlightSearchInput,
  UpgIntentCreated,
} from '@sanpay/models';

@Injectable({ providedIn: 'root' })
export class FlightsService {
  private readonly http = inject(HttpClient);
  airports() {
    return this.http.get<FlightAirport[]>('/api/tourism/flights/airports');
  }
  search(input: FlightSearchInput) {
    return this.http.post<FlightOffer[]>('/api/tourism/flights/search', input);
  }
  quote(input: FlightSearchInput, offerId: string) {
    return this.http.post<FlightQuote>('/api/tourism/flights/quote', {
      ...input,
      offerId,
    });
  }
  /** رزرو ثبت می‌شود و پرداخت به UPG می‌رود */
  book(input: FlightBookingInput) {
    return this.http.post<UpgIntentCreated>(
      '/api/tourism/flights/bookings',
      input,
    );
  }
  bookings() {
    return this.http.get<FlightBookingReceipt[]>(
      '/api/tourism/flights/bookings',
    );
  }
  /** درخواست کنسلی رزرو پرواز (۱۵ دقیقه بعد از ثبت) */
  requestCancellation(id: string, note: string) {
    return this.http.post(
      `/api/tourism/flights/bookings/${encodeURIComponent(id)}/cancel-request`,
      { note },
    );
  }
  /** تصمیم کارمند دربارهٔ جریمهٔ کنسلی (پذیرش/انصراف) */
  cancelDecision(
    id: string,
    accept: boolean,
    penalty: number,
    createdAt: string,
  ) {
    return this.http.post(
      `/api/tourism/flights/bookings/${encodeURIComponent(id)}/cancel-decision`,
      { accept, penalty, createdAt },
    );
  }
  ticket(id: string) {
    return this.http.get(
      `/api/tourism/flights/bookings/${encodeURIComponent(id)}/ticket`,
      { responseType: 'blob' },
    );
  }
}
