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
import { readParty, partyQuery } from './hotel-party';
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
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  private readonly params = this.route.snapshot.queryParamMap;
  protected readonly party = readParty(this.params);
  protected readonly capacity = this.party.adults + this.party.childAges.length;
  protected readonly allowPassport =
    this.params.get('hotelId')?.startsWith('eg:') ?? false;
  protected readonly usePassport = signal(false);
  protected readonly companions = signal(
    Array.from({ length: this.capacity - 1 }, (_, i) => ({
      firstName: '',
      lastName: '',
      mobile: '',
      document: '',
      passport: false,
      age:
        i < this.party.adults - 1
          ? ''
          : String(this.party.childAges[i - this.party.adults + 1]),
    })),
  );
  protected changeGuest(
    index: number,
    key: 'firstName' | 'lastName' | 'mobile' | 'document' | 'age' | 'passport',
    value: string | boolean,
  ) {
    this.companions.update((list) =>
      list.map((g, i) =>
        i === index
          ? {
              ...g,
              [key]: typeof value === 'string' ? toLatinDigits(value) : value,
            }
          : g,
      ),
    );
  }
  private identity(value: string, passport: boolean) {
    return passport
      ? { nationalCode: '', passportNumber: value.trim().toUpperCase() }
      : { nationalCode: value.trim() };
  }

  protected readonly quote = signal<BookingQuote | null>(null);
  protected readonly loading = signal(true);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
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
    required(traveler.nationalCode, { message: 'مدرک شناسایی را وارد کنید' });
    pattern(
      traveler.nationalCode,
      this.allowPassport ? /^[A-Za-z0-9]{5,20}$/ : /^\d{10}$/,
      {
        message: 'شماره مدرک شناسایی معتبر نیست',
      },
    );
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
          this.capacity,
          this.party.childAges,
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

  private fillTraveler(traveler: HotelBookingGuest, key: string): void {
    this.usePassport.set(false);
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
        const companions = this.companions().map((g) => ({
          firstName: g.firstName.trim(),
          lastName: g.lastName.trim(),
          age: Number(g.age),
          mobile: g.mobile.trim() || traveler.mobile.trim(),
          ...this.identity(g.document, g.passport),
        }));
        if (
          (!this.usePassport() && !/^\d{10}$/.test(traveler.nationalCode)) ||
          companions.some(
            (g, i) =>
              !g.firstName ||
              !g.lastName ||
              !PERSIAN_NAME.test(g.firstName) ||
              !PERSIAN_NAME.test(g.lastName) ||
              !/^09\d{9}$/.test(g.mobile) ||
              !(g.passportNumber
                ? /^[A-Z0-9]{5,20}$/.test(g.passportNumber)
                : /^\d{10}$/.test(g.nationalCode)) ||
              !Number.isInteger(g.age) ||
              g.age > 120 ||
              (i < this.party.adults - 1 && g.age < 12),
          )
        ) {
          this.error.set(
            'نام، سن، مدرک شناسایی و شماره تماس مسافران را بررسی کنید',
          );
          return;
        }
        const { intentId } = await firstValueFrom(
          this.tourism.book({
            hotelId: this.hotelId,
            roomId: this.roomId,
            checkin: this.checkin,
            nights: this.nights,
            capacity: this.capacity,
            childAges: this.party.childAges,
            companions,
            expectedAmount: this.quote()?.amount,
            guest: {
              firstName: traveler.firstName.trim(),
              lastName: traveler.lastName.trim(),
              ...this.identity(traveler.nationalCode, this.usePassport()),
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
      queryParams: {
        ...partyQuery(this.party),
        checkin: this.checkin,
        nights: this.nights,
      },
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
