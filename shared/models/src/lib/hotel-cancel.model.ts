export const HOTEL_CANCEL_DELAY_MS = 15 * 60_000;
export const HOTEL_CANCEL_DELAY_MESSAGE =
  'امکان کنسل کردن رزرو ۱۵ دقیقه پس از ثبت فعال می‌شود.';

/**
 * درخواست کنسلی رزرو هتل از سمت کارمند.
 *
 * - `PENDING` پشتیبانی در حال هماهنگی با تأمین‌کننده است («در حال کنسل شدن»).
 * - `APPROVED` تأمین‌کننده پذیرفت و پول برگشت («کنسل شد»).
 * - `REJECTED` تأمین‌کننده نپذیرفت و رزرو قطعی ماند («باطل شد»).
 */
export type HotelCancelRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

/** آخرین درخواست کنسلی یک رزرو، روی کارت رزرو کارمند */
export interface BookingCancelRequestInfo {
  autoUpdate?: boolean;
  penalty?: number;
  status: HotelCancelRequestStatus;
  createdAt: string;
  decidedAt: string | null;
  /** توضیح پشتیبانی هنگام تصمیم */
  note: string | null;
  /** مبلغ برگشتی (ریال) — فقط در APPROVED */
  refundAmount: number | null;
}

/** ردیف «درخواست‌های کنسلی» در داشبورد */
export interface AdminHotelCancelRequest {
  providerPhase?: string | null;
  id: string;
  status: HotelCancelRequestStatus;
  createdAt: string;
  decidedAt: string | null;
  note: string | null;
  refundAmount: number | null;
  employee: { id: string; name: string; nationalCode: string };
  booking: {
    id: string;
    referenceNo: string;
    hotelName: string;
    roomType: string;
    checkin: string;
    nights: number;
    guestName: string;
    /** مبلغ پرداختی کارمند (ریال) — سقف برگشت */
    amount: number;
    status: string;
    /** تأمین‌کننده — فقط برای هماهنگی پشتیبانی، هرگز به کارمند نشان داده نمی‌شود */
    provider: string;
    providerName: string;
    providerReserveId: string | null;
  };
}

export interface AdminHotelCancelApprove {
  /** مبلغی که تأمین‌کننده برمی‌گرداند (ریال)؛ بقیه جریمهٔ کنسلی است */
  refund: number;
  note: string;
}

export const HOTEL_CANCEL_STATUS_LABELS: Record<
  HotelCancelRequestStatus,
  string
> = {
  PENDING: 'در حال کنسل شدن',
  APPROVED: 'کنسل شد',
  REJECTED: 'باطل شد',
};
