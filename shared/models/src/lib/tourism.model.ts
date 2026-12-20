import type { BookingCancelRequestInfo } from './hotel-cancel.model';
/**
 * مدل‌های گردشگری — نمای ساده‌شدهٔ خروجی تأمین‌کننده‌های هتل که به اپ کارمند
 * می‌رسد. جزئیات خام هر API در بک‌اند می‌ماند و فقط چیزی که در UI نمایش داده
 * می‌شود اینجا مدل شده است.
 *
 * **همهٔ شناسه‌ها رشته‌های مبهم‌اند** (`"hy:1234"`، `"eg:740:12:5"`). تأمین‌کننده
 * داخلشان کدگذاری شده تا بک‌اند بداند درخواست را کجا بفرستد. اپ هیچ‌وقت این
 * رشته را پارس نمی‌کند و فقط همان چیزی را که گرفته پس می‌دهد.
 */

/** یک شهر قابل انتخاب در جست‌وجوی هتل */
export interface TourismCity {
  id: string;
  name: string;
}

/** هتل در فهرست — بدون قیمت و ظرفیت */
export interface HotelSummary {
  id: string;
  name: string;
  /** تعداد ستاره (۰ تا ۵) */
  rate: number;
  /** نوع اقامتگاه: هتل، هتل‌آپارتمان، … */
  type: string;
  cityId: string;
  cityName: string;
  address: string;
  /** تصویر شاخص */
  photo: string | null;
}

/** امکانات هتل — کلید اسلاگ انگلیسی، مقدار true/false */
export type HotelFacilities = Record<string, boolean>;

/** مکان دیدنی یا مهم نزدیک هتل */
export interface NearPlace {
  title: string;
  /** فاصله به‌صورت متن آمادهٔ نمایش («۱۴ دقیقه با ماشین») */
  distance: string;
}

/** نظر یک مسافر دربارهٔ هتل؛ ممکن است تأمین‌کننده‌ای نظری برنگرداند. */
export interface HotelReview {
  author: string;
  rating: number;
  comment: string;
  reviewedAt?: string | null;
}

export interface HotelDetail extends HotelSummary {
  description: string;
  checkInTimeFrom: string;
  checkOutTimeFrom: string;
  facilities: HotelFacilities;
  nearPlaces: NearPlace[];
  reviews: HotelReview[];
  /** گالری تصاویر */
  images: string[];
  geo: { lat: number; lng: number } | null;
}

/** یک اتاق قابل رزرو در بازهٔ تاریخ جست‌وجو شده */
export interface RoomOffer {
  roomId: string;
  /** نام نوع اتاق («اتاق یک تخته») */
  roomType: string;
  /** ظرفیت نفرات */
  capacity: number;
  /** صبحانه دارد؟ */
  breakfast: boolean;
  /** تعداد تخت اضافه قابل درخواست */
  extraBed: number;
  /** تعداد اتاق خالی */
  freeCapacity: number;
  /** قیمت کل اقامت برای این اتاق (ریال) */
  price: number;
  /** قیمت بورد هتل — برای نمایش تخفیف (ریال) */
  rackRate: number;
}

/** نتیجهٔ جست‌وجوی اتاق‌های یک هتل برای تاریخ مشخص */
export interface HotelAvailability {
  hotelId: string;
  hotelName: string;
  /**
   * مشخصات کارت هتل، همان‌طور که خود جست‌وجوی تأمین‌کننده برمی‌گرداند
   * (هتل‌یار `searchHotel`، اقامت۲۴ `suggestion`) — تا فهرستِ تاریخ‌دار برای
   * عکس و ستاره به کاتالوگ جدا نیازی نداشته باشد. در جست‌وجوی تک‌هتل
   * (صفحهٔ هتل) ممکن است خالی بماند.
   */
  rate?: number;
  type?: string;
  address?: string;
  photo?: string | null;
  /** ISO date (YYYY-MM-DD) */
  checkin: string;
  checkout: string;
  nights: number;
  rooms: RoomOffer[];
}

/** کیف پول گردشگریِ قابل استفاده برای رزرو */
export interface TourismWallet {
  allocationId: string;
  name: string;
  icon: string | null;
  /** حداکثر مبلغ قابل برداشت (ریال) */
  max: number;
  expiresAt: string;
}

/** پیش‌فاکتور رزرو: قیمت + کیف‌پول‌های قابل استفاده */
export interface BookingQuote {
  hotelId: string;
  hotelName: string;
  room: RoomOffer;
  checkin: string;
  checkout: string;
  nights: number;
  /** مبلغ قابل پرداخت (ریال) */
  amount: number;
  wallets: TourismWallet[];
  totalAvailable: number;
}

export interface BookingGuest {
  firstName: string;
  lastName: string;
  /** کد ملی */
  nationalCode: string;
  mobile: string;
}

/** مشخصات کامل یک مسافر در دفترچهٔ مسافران کاربر (رزرو قبلی یا ثبت‌شده در پروفایل). */
export interface PreviousTraveler extends BookingGuest {
  id: string;
  /** آخرین زمانی که این مشخصات در یک رزرو استفاده شده است. */
  lastUsedAt: string;
  /** نام انگلیسی — فرم پرواز فقط این را پر می‌کند، هرگز نام فارسی را */
  firstNameEn?: string;
  lastNameEn?: string;
  /** مشخصات تکمیلی؛ تاریخ تولد از هتل و پرواز، بقیه فقط از پرواز. */
  birthdate?: string;
  gender?: 'male' | 'female';
  nationality?: string;
  passportNumber?: string;
  passportExpirationDate?: string;
  passportIssueCountry?: string;
}

/** ورودی افزودن یا ویرایش مسافر در دفترچهٔ مسافران پروفایل */
export interface SaveTravelerInput {
  nationalCode: string;
  firstName?: string;
  lastName?: string;
  firstNameEn?: string;
  lastNameEn?: string;
  mobile?: string;
  /** YYYY-MM-DD */
  birthdate?: string;
  gender?: 'male' | 'female';
  /** ISO 3166-1 alpha-2 (e.g. IR) */
  nationality?: string;
  passportNumber?: string;
  /** YYYY-MM-DD */
  passportExpirationDate?: string;
  /** ISO 3166-1 alpha-2 */
  passportIssueCountry?: string;
}

/** مسافر رزرو هتل؛ تاریخ تولد فقط در دفترچهٔ مسافران ذخیره می‌شود */
export interface HotelBookingGuest extends BookingGuest {
  /** YYYY-MM-DD */
  birthdate: string;
  /** اختیاری — فقط در دفترچهٔ مسافران برای رزرو پرواز ذخیره می‌شود */
  firstNameEn?: string;
  lastNameEn?: string;
}

export interface HotelCompanion extends BookingGuest {
  age: number;
  passportNumber?: string;
}

export interface CreateBookingInput {
  companions?: HotelCompanion[];
  capacity?: number;
  childAges?: number[];
  expectedAmount?: number;
  hotelId: string;
  roomId: string;
  /** ISO date (YYYY-MM-DD) */
  checkin: string;
  nights: number;
  guest: HotelBookingGuest & { passportNumber?: string };
}

/**
 * وضعیت رزرو.
 *
 * - `CONFIRMED` قطعی است.
 * - `HOLD` اتاق نگه داشته شده و منتظر نهایی‌سازی ماست (فقط اقامت۲۴؛ مهلت دارد).
 * - `PENDING` ظرفیت آفلاین — تأمین‌کننده یا هتل باید تأیید کند.
 * - `CANCELING` کنسلی درخواست شده و جریمه‌اش اعلام شده، منتظر تأیید کارمند.
 * - `MODIFYING` تغییر درخواست شده و هزینه‌اش اعلام شده، منتظر تأیید کارمند.
 * - `CANCEL_REQUESTED` کارمند کنسلی خواسته؛ پشتیبانی با تأمین‌کننده هماهنگ می‌کند.
 * - `REJECTED` / `CANCELED` وضعیت‌های نهایی.
 */
export type BookingStatus =
  | 'AWAITING_PAYMENT'
  | 'CONFIRMED'
  | 'HOLD'
  | 'PENDING'
  | 'CANCELING'
  | 'MODIFYING'
  | 'CANCEL_REQUESTED'
  | 'REJECTED'
  | 'CANCELED';

/** رسید رزرو — چیزی که بعد از پرداخت به کارمند نشان داده می‌شود */
export interface BookingReceipt {
  providerReserveId?: string | null;
  id: string;
  /** شمارهٔ پیگیری داخلی صنعت‌پی (۸ رقمی) */
  referenceNo: string;
  status: BookingStatus;
  /** نام تأمین‌کننده برای نمایش در رسید («هتل‌یار» / «اقامت۲۴») */
  providerName: string;
  hotelName: string;
  roomType: string;
  checkin: string;
  checkout: string;
  nights: number;
  guestName: string;
  /** مبلغ کسرشده (ریال) */
  amount: number;
  walletName: string;
  /** ماندهٔ کیف پول بعد از رزرو (ریال) */
  remainingAfter: number;
  /** توضیح هتل‌یار برای رزرو ردشده یا کنسل‌شده (از webhook) */
  statusNote?: string | null;
  /** مبلغ برگشت‌خورده به کیف پول بابت رد یا کنسلی (ریال) */
  refundedAmount?: number | null;
  /** جریمهٔ کنسلیِ اعلام‌شده در وضعیت CANCELING (ریال) */
  cancellationFee?: number | null;
  /** مهلت نهایی‌سازی در وضعیت HOLD (ISO) */
  holdExpiresAt?: string | null;
  /** آخرین درخواست کنسلی کارمند برای این رزرو */
  cancelRequest?: BookingCancelRequestInfo | null;
  createdAt: string;
}
