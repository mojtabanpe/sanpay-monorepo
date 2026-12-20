import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  BookingQuote,
  BookingCancelRequestInfo,
  BookingReceipt,
  CreateBookingInput,
  HotelAvailability,
  HotelDetail,
  HotelPage,
  HotelPageRequest,
  HotelSummary,
  PreviousTraveler,
  SaveTravelerInput,
  TourismCity,
  UpgIntentCreated,
} from '@sanpay/models';
import { Observable } from 'rxjs';

export interface HotelSearchFilters {
  /** YYYY-MM-DD */
  checkin: string;
  nights: number;
  /** شناسهٔ مبهم شهر؛ خالی یعنی همهٔ شهرها */
  cityId: string;
  /** حداقل ستاره؛ ۰ یعنی بدون فیلتر */
  rate: number;
  /** تعداد نفرات هر اتاق */
  capacity: number;
  childAges?: number[];
}

@Injectable({ providedIn: 'root' })
export class TourismService {
  private readonly http = inject(HttpClient);

  cities(): Observable<TourismCity[]> {
    return this.http.get<TourismCity[]>('/api/tourism/cities');
  }

  /** فهرست هتل‌ها؛ `cityId` ندهید یعنی همهٔ شهرها */
  hotels(cityId?: string): Observable<HotelSummary[]> {
    const params = cityId ? new HttpParams().set('cityId', cityId) : undefined;
    return this.http.get<HotelSummary[]>('/api/tourism/hotels', { params });
  }

  /** یک صفحه از فهرست هتل؛ فیلتر و مرتب‌سازی سمت سرور روی کل نتیجه */
  hotelPage(request: HotelPageRequest): Observable<HotelPage> {
    const { cityId, ...rest } = request;
    return this.http.post<HotelPage>('/api/tourism/hotels/page', {
      ...rest,
      ...(cityId ? { cityId } : {}),
    });
  }

  hotel(hotelId: string): Observable<HotelDetail> {
    return this.http.get<HotelDetail>(
      `/api/tourism/hotels/${encodeURIComponent(hotelId)}`,
    );
  }

  /** اتاق‌های خالی یک هتل در تاریخ مشخص */
  availability(
    hotelId: string,
    checkin: string,
    nights: number,
    capacity = 2,
    childAges: number[] = [],
  ): Observable<HotelAvailability[]> {
    return this.http.post<HotelAvailability[]>('/api/tourism/search', {
      checkin,
      nights,
      hotelId,
      rate: 0,
      capacity,
      childAges,
    });
  }

  search(filters: HotelSearchFilters): Observable<HotelAvailability[]> {
    // شناسهٔ خالی حذف می‌شود، نه اینکه رشتهٔ خالی برود — بک‌اند «نبودن» را
    // «همهٔ شهرها» می‌فهمد
    const { cityId, ...rest } = filters;
    return this.http.post<HotelAvailability[]>('/api/tourism/search', {
      ...rest,
      ...(cityId ? { cityId } : {}),
    });
  }

  /** پیش‌فاکتور اتاق + کیف‌پول‌های گردشگری قابل استفاده */
  quote(
    hotelId: string,
    roomId: string,
    checkin: string,
    nights: number,
    capacity = 1,
    childAges: number[] = [],
  ): Observable<BookingQuote> {
    const params = new HttpParams()
      .set('hotelId', hotelId)
      .set('roomId', roomId)
      .set('checkin', checkin)
      .set('nights', nights)
      .set('capacity', capacity)
      .set('childAges', childAges.join(','));
    return this.http.get<BookingQuote>('/api/tourism/quote', { params });
  }

  /** رزرو ثبت می‌شود و پرداخت به UPG می‌رود */
  book(input: CreateBookingInput): Observable<UpgIntentCreated> {
    return this.http.post<UpgIntentCreated>('/api/tourism/bookings', input);
  }

  refreshBooking(id: string) {
    return this.http.post<{
      changed: boolean;
      retryAfter: number;
      reload?: boolean;
      unavailable?: boolean;
    }>(`/api/tourism/bookings/${encodeURIComponent(id)}/refresh`, {});
  }

  myBookings(): Observable<BookingReceipt[]> {
    return this.http.get<BookingReceipt[]>('/api/tourism/bookings');
  }

  /** رسید PDF رزرو قطعی هتل */
  hotelVoucher(id: string): Observable<Blob> {
    return this.http.get(
      `/api/tourism/bookings/${encodeURIComponent(id)}/voucher`,
      { responseType: 'blob' },
    );
  }

  /** درخواست کنسلی رزرو قطعی — پشتیبانی با هتل هماهنگ می‌کند */
  decideCancel(
    id: string,
    accept: boolean,
    penalty: number,
    createdAt: string,
  ) {
    return this.http.post(`/api/tourism/bookings/${id}/cancel-decision`, {
      accept,
      penalty,
      createdAt,
    });
  }

  requestCancel(bookingId: string): Observable<BookingCancelRequestInfo> {
    return this.http.post<BookingCancelRequestInfo>(
      `/api/tourism/bookings/${bookingId}/cancel-request`,
      {},
    );
  }

  previousTravelers(): Observable<PreviousTraveler[]> {
    return this.http.get<PreviousTraveler[]>('/api/tourism/travelers');
  }

  createTraveler(input: SaveTravelerInput): Observable<PreviousTraveler> {
    return this.http.post<PreviousTraveler>('/api/tourism/travelers', input);
  }

  updateTraveler(
    id: string,
    input: SaveTravelerInput,
  ): Observable<PreviousTraveler> {
    return this.http.patch<PreviousTraveler>(
      `/api/tourism/travelers/${encodeURIComponent(id)}`,
      input,
    );
  }

  deleteTraveler(id: string): Observable<{ ok: boolean }> {
    return this.http.delete<{ ok: boolean }>(
      `/api/tourism/travelers/${encodeURIComponent(id)}`,
    );
  }
}
