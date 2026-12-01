import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, effect, inject, signal } from '@angular/core';
import {
  FormField,
  form,
  minLength,
  pattern,
  required,
  submit,
} from '@angular/forms/signals';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '@sanpay/applets/auth';
import { SanpayDatePickerWidth } from '@sanpay/dates';
import {
  BookingQuote,
  HotelBookingGuest,
  PreviousTraveler,
} from '@sanpay/models';
import { JalaliDate } from '@spartan-ng/brain/date-time';
import { HlmButtonImports } from '@sanpay/ui/button';
import { HlmCardImports } from '@sanpay/ui/card';
import { HlmDatePickerImports } from '@sanpay/ui/date-picker';
import { HlmFieldImports } from '@sanpay/ui/field';
import { HlmInputImports } from '@sanpay/ui/input';
import { HlmSheetImports } from '@sanpay/ui/sheet';
import { HlmSkeletonImports } from '@sanpay/ui/skeleton';
import { toLatinDigits } from '@sanpay/forms';
import { firstValueFrom } from 'rxjs';
import { TourismService } from '../data-access/tourism.service';
import { TravelerBook } from '../ui/traveler-book';
import {
  faNumber,
  isoToJalali,
  jalali,
  jalaliLong,
  jalaliToIso,
  today,
  toman,
} from '../format';

/** همان الگوی نام انگلیسی فرم پرواز؛ خالی هم مجاز است (اختیاری) */
const LATIN_NAME = /^([A-Za-z][A-Za-z' -]{0,69})?$/;

/** حروف فارسی، فاصله و نیم‌فاصله — بدون رقم و بدون حرف لاتین (مثل API) */
const PERSIAN_NAME =
  /^(?:(?![\u0660-\u0669\u06F0-\u06F9])[\u0600-\u06FF\u200c ])+$/;

/** فیلد نام فارسی هتل فقط نام فارسی می‌گیرد — هرگز نام انگلیسی */
function persianOnly(value: string | undefined): string {
  const name = value?.trim() ?? '';
  return PERSIAN_NAME.test(name) ? name : '';
}

@Component({
  selector: 'tourism-booking',
  imports: [
    HlmButtonImports,
    HlmCardImports,
    HlmDatePickerImports,
    HlmFieldImports,
    HlmInputImports,
    HlmSheetImports,
    HlmSkeletonImports,
    FormField,
    SanpayDatePickerWidth,
    TravelerBook,
  ],
  templateUrl: './booking.html',
})
export class BookingPage {
  private readonly tourism = inject(TourismService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly quote = signal<BookingQuote | null>(null);
  protected readonly loading = signal(true);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly previousTravelers = signal<PreviousTraveler[]>([]);
  protected readonly selectedTraveler = signal<string | null>(null);
  protected readonly travelerPickerOpen = signal(false);

  protected readonly travelerModel = signal<Required<HotelBookingGuest>>({
    firstName: '',
    lastName: '',
    nationalCode: '',
    mobile: '',
    birthdate: '',
    firstNameEn: '',
    lastNameEn: '',
  });
  protected readonly travelerForm = form(this.travelerModel, (traveler) => {
    required(traveler.firstName, { message: 'نام مسافر را وارد کنید' });
    minLength(traveler.firstName, 2, { message: 'نام باید حداقل ۲ حرف باشد' });
    pattern(traveler.firstName, PERSIAN_NAME, {
      message: 'نام را با حروف فارسی بنویسید',
    });
    required(traveler.lastName, {
      message: 'نام خانوادگی مسافر را وارد کنید',
    });
    minLength(traveler.lastName, 2, {
      message: 'نام خانوادگی باید حداقل ۲ حرف باشد',
    });
    pattern(traveler.lastName, PERSIAN_NAME, {
      message: 'نام خانوادگی را با حروف فارسی بنویسید',
    });
    pattern(traveler.nationalCode, /^\d{10}$/, {
      message: 'کد ملی باید ۱۰ رقم باشد',
    });
    pattern(traveler.mobile, /^09\d{9}$/, {
      message: 'شمارهٔ موبایل معتبر نیست',
    });
    required(traveler.birthdate, { message: 'تاریخ تولد مسافر را وارد کنید' });
    // اختیاری؛ اگر پر شود همان قاعدهٔ فرم پرواز
    pattern(traveler.firstNameEn, LATIN_NAME, {
      message: 'فقط حروف انگلیسی',
    });
    pattern(traveler.lastNameEn, LATIN_NAME, {
      message: 'فقط حروف انگلیسی',
    });
  });

  // کیبورد فارسی آیفون ارقام فارسی می‌فرستد و /^\d{10}$/ ردشان می‌کند؛
  // فونت FD هر دو را یکسان نشان می‌دهد، پس کاربر علت خطا را نمی‌بیند.
  private readonly latinDigits = effect(() => {
    const t = this.travelerModel();
    const nationalCode = toLatinDigits(t.nationalCode);
    const mobile = toLatinDigits(t.mobile);
    if (nationalCode !== t.nationalCode || mobile !== t.mobile)
      this.travelerModel.set({ ...t, nationalCode, mobile });
  });

  // همان بازهٔ فرم پرواز
  protected readonly minJalaliBirthdate = isoToJalali('1900-01-01');
  protected readonly defaultJalaliBirthdate = isoToJalali('2000-01-01');
  protected readonly maxJalaliBirthdate = isoToJalali(today());
  protected readonly jalaliBirthdate = computed(() => {
    const value = this.travelerModel().birthdate;
    return value ? isoToJalali(value) : undefined;
  });
  protected readonly allocationId = signal('');

  private readonly params = this.route.snapshot.queryParamMap;
  private readonly hotelId = this.params.get('hotelId') ?? '';
  private readonly roomId = this.params.get('roomId') ?? '';
  private readonly checkin = this.params.get('checkin') ?? '';
  private readonly nights = Number(this.params.get('nights') ?? 1);

  protected readonly selectedWallet = computed(() =>
    this.quote()?.wallets.find(
      (wallet) => wallet.allocationId === this.allocationId(),
    ),
  );

  /** آنچه کیف پول گردشگری کفافش را نمی‌دهد — در UPG با کارت پرداخت می‌شود */
  protected readonly shortfall = computed(() =>
    Math.max(
      0,
      (this.quote()?.amount ?? 0) - (this.selectedWallet()?.max ?? 0),
    ),
  );

  constructor() {
    void this.load();
    void this.loadPreviousTravelers();
  }

  /** «خودم» جدا دکمه دارد؛ کد ملی خود کارمند دوباره در فهرست نمی‌آید */
  protected readonly otherTravelers = computed(() => {
    const own = this.auth.profile()?.nationalCode;
    return this.previousTravelers().filter((t) => t.nationalCode !== own);
  });

  /** نام فارسی یا خالی — هتل هرگز نام انگلیسی را در فیلد «نام» پیشنهاد نمی‌دهد */
  protected persianName(traveler: PreviousTraveler): string {
    return [persianOnly(traveler.firstName), persianOnly(traveler.lastName)]
      .filter(Boolean)
      .join(' ');
  }

  protected selectSelf(): void {
    const profile = this.auth.profile();
    if (!profile) return;
    this.fillTraveler(
      {
        firstName: profile.firstName,
        lastName: profile.lastName,
        nationalCode: profile.nationalCode,
        mobile: profile.phone ?? '',
        birthdate:
          profile.birthDate ??
          this.saved(profile.nationalCode)?.birthdate ??
          '',
        // نام انگلیسیِ خود کارمند اگر قبلاً در رزروی ثبت شده باشد
        firstNameEn: this.saved(profile.nationalCode)?.firstNameEn,
        lastNameEn: this.saved(profile.nationalCode)?.lastNameEn,
      },
      'self',
    );
  }

  protected openTravelerPicker(): void {
    this.travelerPickerOpen.set(true);
  }

  protected onTravelerPickerState(state: string): void {
    if (state === 'closed') {
      this.travelerPickerOpen.set(false);
    }
  }

  protected selectPrevious(traveler: PreviousTraveler): void {
    this.fillTraveler(
      { ...traveler, birthdate: traveler.birthdate ?? '' },
      traveler.nationalCode,
    );
    this.travelerPickerOpen.set(false);
  }

  protected travelerEdited(): void {
    this.selectedTraveler.set(null);
  }

  protected updateBirthdate(value: JalaliDate | null): void {
    this.travelerModel.update((traveler) => ({
      ...traveler,
      birthdate: value ? jalaliToIso(value) : '',
    }));
    this.travelerForm.birthdate().markAsTouched();
    this.travelerEdited();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const quote = await firstValueFrom(
        this.tourism.quote(
          this.hotelId,
          this.roomId,
          this.checkin,
          this.nights,
        ),
      );
      this.quote.set(quote);
      // هر کارمند فقط یک کیف پول گردشگری دارد
      this.allocationId.set(quote.wallets[0]?.allocationId ?? '');
    } catch (error) {
      this.error.set(message(error, 'دریافت اطلاعات رزرو ناموفق بود'));
    } finally {
      this.loading.set(false);
    }
  }

  private async loadPreviousTravelers(): Promise<void> {
    try {
      const travelers = await firstValueFrom(this.tourism.previousTravelers());
      this.previousTravelers.set(travelers);
    } catch {
      // اختلال این فهرست نباید جلوی رزرو یا ورود دستی مشخصات را بگیرد.
      this.previousTravelers.set([]);
    }
  }

  private saved(nationalCode: string): PreviousTraveler | undefined {
    return this.previousTravelers().find(
      (t) => t.nationalCode === nationalCode,
    );
  }

  private fillTraveler(traveler: HotelBookingGuest, key: string): void {
    this.travelerModel.set({
      firstName: persianOnly(traveler.firstName),
      lastName: persianOnly(traveler.lastName),
      nationalCode: traveler.nationalCode,
      mobile: traveler.mobile,
      birthdate: traveler.birthdate,
      firstNameEn: traveler.firstNameEn ?? '',
      lastNameEn: traveler.lastNameEn ?? '',
    });
    this.selectedTraveler.set(key);
  }

  /** رزرو ثبت و پرداخت به UPG سپرده می‌شود (اعتبار، کارت یا هر دو) */
  protected confirm(): void {
    if (this.busy()) return;

    void submit(this.travelerForm, async () => {
      this.busy.set(true);
      this.error.set(null);
      try {
        const traveler = this.travelerModel();
        const { intentId } = await firstValueFrom(
          this.tourism.book({
            hotelId: this.hotelId,
            roomId: this.roomId,
            checkin: this.checkin,
            nights: this.nights,
            guest: {
              firstName: traveler.firstName.trim(),
              lastName: traveler.lastName.trim(),
              nationalCode: traveler.nationalCode.trim(),
              mobile: traveler.mobile.trim(),
              birthdate: traveler.birthdate,
              ...(traveler.firstNameEn?.trim()
                ? { firstNameEn: traveler.firstNameEn.trim() }
                : {}),
              ...(traveler.lastNameEn?.trim()
                ? { lastNameEn: traveler.lastNameEn.trim() }
                : {}),
            },
          }),
        );
        await this.router.navigate(['/upg', intentId]);
      } catch (error) {
        this.error.set(message(error, 'ثبت رزرو ناموفق بود'));
      } finally {
        this.busy.set(false);
      }
    });
  }

  protected back(): void {
    void this.router.navigate(['/tourism/hotels', this.hotelId], {
      queryParams: { checkin: this.checkin, nights: this.nights },
    });
  }

  protected stayLabel(quote: BookingQuote): string {
    // «—» و نه «•» — نقطه‌وسط کنار رقم فارسی شبیه صفر خوانده می‌شود
    return `${jalaliLong(quote.checkin)} تا ${jalaliLong(quote.checkout)} — ${faNumber(quote.nights)} شب`;
  }

  protected readonly toman = toman;
  protected readonly count = faNumber;
  protected readonly jalali = jalali;
}

/** پیام خطای فارسیِ بک‌اند را نشان می‌دهیم، نه متن خام HTTP */
function message(error: unknown, fallback: string): string {
  if (error instanceof HttpErrorResponse) {
    const detail = error.error?.message;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail) && typeof detail[0] === 'string')
      return detail[0];
  }
  return fallback;
}
