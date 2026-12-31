import { tourismSms } from '../auth/tourism-sms';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  BookingQuote,
  BookingReceipt,
  PreviousTraveler,
  SaveTravelerInput,
  BookingStatus,
  HotelAvailability,
  HotelCard,
  HotelDetail,
  HotelPage,
  HotelSummary,
  TourismCity,
  TourismWallet,
  UpgIntentCreated,
  allowedHotelRate,
  applyHotelFilters,
  effectiveHotelMinRate,
  hotelMaxCapacity,
  hotelPriceBounds,
  hotelTypeOptions,
  MIN_HOTEL_STARS,
} from '@sanpay/models';
import { checkParty, hotelPassengers } from './hotel-party';
import { HotelHoldRejected } from '../upg/hotel-hold-rejected';
import { randomInt } from 'node:crypto';
import { PaymentIntent } from '../../generated/prisma/client';
import { SmsService } from '../auth/sms.service';
import { notifyEmployeeSms } from '../auth/status-sms';
import { PrismaService } from '../prisma/prisma.service';
import { UpgService } from '../upg/upg.service';
import {
  CreateBookingDto,
  HotelPageDto,
  SearchHotelsDto,
} from './dto/tourism.dto';
import { toCancelInfo } from './hotel-cancel.service';
import { TravelersService } from './travelers.service';
import {
  PROVIDER_BOOKING_DISABLED_NOTE,
  providerBookingDisabled,
} from './provider-booking';
import { HotelProviderRouter } from './providers/hotel-provider.router';
import {
  PROVIDER_NAMES,
  ProviderKey,
  providerOf,
  sameProvider,
  employeeHotelCode,
  sanitizeEmployeeStatusNote,
} from './providers/provider-id';

/**
 * نتیجهٔ کامل هر جست‌وجو چند دقیقه نگه داشته می‌شود تا ورق زدن و عوض کردن
 * فیلتر دوباره سراغ تأمین‌کننده نرود — جست‌وجوی مشهد ۹ ثانیه و کاتالوگ
 * «همهٔ شهرها» ۲۰ ثانیه طول کشید (اندازه‌گیری‌شده). قیمت‌ها در این بازه
 * ممکن است کهنه شوند؛ پیش‌فاکتور (`quote`) همیشه قیمت تازه می‌گیرد.
 */
const LIST_TTL_MS = 5 * 60 * 1000;
const LIST_CACHE_MAX = 100;

@Injectable()
export class TourismService {
  private readonly logger = new Logger(TourismService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: HotelProviderRouter,
    private readonly upg: UpgService,
    private readonly travelers: TravelersService,
    @Optional() private readonly sms?: SmsService,
  ) {}

  /** شهرهای هر دو تأمین‌کننده، با اعمال قاعدهٔ «مشهد → اقامت۲۴» */
  cities(): Promise<TourismCity[]> {
    return this.providers.cities();
  }

  /**
   * فهرست هتل‌ها. `cityId` نداده یعنی همهٔ شهرها، که یعنی هر دو تأمین‌کننده.
   *
   * وقتی شهر مشخص است فقط یک تأمین‌کننده صدا زده می‌شود — شناسهٔ شهر خودش
   * می‌گوید کدام.
   */
  async hotels(cityId: string | null): Promise<HotelSummary[]> {
    if (cityId) {
      const provider = await this.providers.forId(cityId);
      const hotels = await provider.hotels(cityId);
      return hotels.filter((hotel) => allowedHotelRate(hotel.rate));
    }

    const [active, assignCity] = await Promise.all([
      this.providers.all(),
      this.providers.cityAssigner(),
    ]);
    const lists = await Promise.all(
      active.map((provider) =>
        this.safe(provider.key, () => provider.hotels(null)),
      ),
    );

    // شهرهایی که به تأمین‌کنندهٔ دیگر سپرده شده‌اند نباید از provider فعلی بیایند،
    // وگرنه کارمند هتلی می‌بیند که قرار بوده از تأمین‌کنندهٔ دیگری سرو شود
    return lists
      .flat()
      .filter(
        (hotel) =>
          allowedHotelRate(hotel.rate) &&
          (providerOf(hotel.id) === 'eg' ||
            assignCity(hotel.cityName) !== 'eg'),
      );
  }

  /**
   * یک صفحه از فهرست هتل. فیلتر و مرتب‌سازی روی **کل** نتیجه اجرا می‌شود و فقط
   * همان صفحه — بدون فهرست اتاق‌ها، که ۹۷٪ حجم پاسخ بود — به اپ می‌رود.
   */
  async hotelPage(dto: HotelPageDto): Promise<HotelPage> {
    checkParty(dto.capacity, dto.childAges ?? []);
    const cityId = dto.cityId || null;
    if (cityId) this.assertFutureDate(dto.checkin);
    const key = cityId
      ? `${cityId}|${dto.checkin}|${dto.nights}|${dto.capacity}|${(dto.childAges ?? []).join(',')}`
      : 'catalog';
    const cards = await this.cachedList(key, async () => {
      if (!cityId) return this.hotels(null);
      const [provider, cities] = await Promise.all([
        this.providers.forId(cityId),
        this.cities(),
      ]);
      const results = await provider.search({
        checkin: dto.checkin,
        nights: dto.nights,
        hotelId: null,
        cityId,
        // فیلتر ستارهٔ ۳ به بالا سمت سرور: هم به تأمین‌کننده می‌رود هم
        // روی نتیجه اعمال می‌شود تا شمارندهٔ «X اقامتگاه پیدا شد» دقیق باشد
        rate: MIN_HOTEL_STARS,
        capacity: dto.capacity,
        childAges: dto.childAges ?? [],
      });
      const cityName = cities.find((city) => city.id === cityId)?.name ?? '';
      return results
        .filter(
          (result) =>
            result.rooms.length > 0 && allowedHotelRate(result.rate ?? 0),
        )
        .map((result) => cardOf(result, cityId, cityName));
    });

    const filtered = applyHotelFilters([...cards], dto.filters);
    const start = (dto.page - 1) * dto.pageSize;
    return {
      items: filtered
        .slice(start, start + dto.pageSize)
        .map((card) => ({ ...card, rooms: undefined })),
      total: filtered.length,
      unfilteredTotal: cards.length,
      page: dto.page,
      pageSize: dto.pageSize,
      facets: {
        types: hotelTypeOptions(cards, dto.filters.types),
        priceBounds: hotelPriceBounds(cards),
        maxCapacity: hotelMaxCapacity(cards),
      },
    };
  }

  private readonly listCache = new Map<
    string,
    { at: number; value: Promise<HotelCard[]> }
  >();

  /** درخواست‌های هم‌زمانِ یک کلید یک تماس مشترک دارند؛ خطا کش نمی‌شود */
  private cachedList(
    key: string,
    load: () => Promise<HotelCard[]>,
  ): Promise<HotelCard[]> {
    const hit = this.listCache.get(key);
    if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.value;
    const value = load();
    this.listCache.delete(key);
    this.listCache.set(key, { at: Date.now(), value });
    value.catch(() => {
      if (this.listCache.get(key)?.value === value) this.listCache.delete(key);
    });
    // Map ترتیب درج را نگه می‌دارد؛ قدیمی‌ترین اول حذف می‌شود
    while (this.listCache.size > LIST_CACHE_MAX) {
      this.listCache.delete(this.listCache.keys().next().value as string);
    }
    return value;
  }

  async hotel(hotelId: string): Promise<HotelDetail> {
    const provider = await this.providers.forId(hotelId);
    const hotel = await provider.hotel(hotelId);
    if (!hotel || !allowedHotelRate(hotel.rate, true)) {
      throw new NotFoundException('هتل پیدا نشد');
    }
    return hotel;
  }

  /** جست‌وجوی اتاق خالی — تاریخ گذشته همین‌جا رد می‌شود، نه در تأمین‌کننده */
  async search(dto: SearchHotelsDto): Promise<HotelAvailability[]> {
    this.assertFutureDate(dto.checkin);

    checkParty(dto.capacity, dto.childAges ?? []);
    const params = {
      checkin: dto.checkin,
      nights: dto.nights,
      hotelId: dto.hotelId ?? null,
      cityId: dto.cityId ?? null,
      // حداقل ۳ ستاره — فیلتر سمت سرور، مستقل از مقدار کلاینت
      rate: effectiveHotelMinRate(dto.rate),
      capacity: dto.capacity,
      childAges: dto.childAges ?? [],
    };

    // هتل یا شهر مشخص → فقط همان تأمین‌کننده. جست‌وجوی تاریخ‌دارِ «همهٔ
    // شهرها» عمداً پذیرفته نمی‌شود: یعنی searchHotel سراسری هتل‌یار به‌علاوهٔ
    // suggestion سراسری اقامت۲۴، برای فهرستی که کسی تا ته نمی‌خواندش. بدون شهر،
    // اپ کاتالوگ بی‌قیمت (`GET /hotels`) را نشان می‌دهد.
    const scope = dto.hotelId ?? dto.cityId;
    if (!scope) {
      throw new BadRequestException(
        'برای جست‌وجوی اتاق خالی، شهر را انتخاب کنید',
      );
    }
    const results = await (await this.providers.forId(scope)).search(params);
    // هتلِ مشخص با ستارهٔ نامعلوم رد نمی‌شود؛ جست‌وجوی شهری فقط ۳ ستاره به بالا
    return results.filter((result) =>
      allowedHotelRate(result.rate ?? 0, !!dto.hotelId),
    );
  }

  /** پیش‌فاکتور: قیمت اتاق + کیف‌پول‌های گردشگری قابل استفاده */
  async quote(
    employeeId: string,
    hotelId: string,
    roomId: string,
    checkin: string,
    nights: number,
    capacity = 1,
    childAges: number[] = [],
  ): Promise<BookingQuote> {
    sameProvider(hotelId, roomId);

    const [availability] = await this.search({
      checkin,
      nights,
      hotelId,
      rate: 0,
      capacity,
      childAges,
    });

    const room = availability?.rooms.find(
      (item) =>
        item.roomId === roomId &&
        item.capacity >= capacity &&
        item.freeCapacity > 0 &&
        item.price > 0,
    );
    if (!room) {
      throw new NotFoundException(
        'این اتاق در تاریخ انتخابی موجود نیست؛ تاریخ دیگری را امتحان کنید',
      );
    }

    const wallets = await this.tourismWallets(employeeId);

    return {
      hotelId: availability.hotelId,
      hotelName: availability.hotelName,
      room,
      checkin: availability.checkin,
      checkout: availability.checkout,
      nights: availability.nights,
      amount: room.price,
      wallets,
      totalAvailable: wallets.reduce((sum, wallet) => sum + wallet.max, 0),
    };
  }

  /**
   * شروع رزرو: رکورد رزرو و درخواست پرداخت UPG ساخته می‌شود و کارمند برای
   * پرداخت (اعتبار، کارت یا هر دو) به `/upg/:intentId` می‌رود.
   *
   * ترتیب با UPG عمداً این است:
   *
   *   ۱. پیش‌فاکتور و ظرفیت چک می‌شود؛ رکورد `AWAITING_PAYMENT` نوشته می‌شود
   *   ۲. UPG کل مبلغ را جمع و کسر می‌کند (`HotelBookingFulfiller`)
   *   ۳. تازه آن موقع رزرو نزد تأمین‌کننده ثبت (و اگر HOLD بود نهایی) می‌شود
   *   ۴. هر شکستی در گام ۳ یعنی UPG همهٔ پول را به منبعش برمی‌گرداند
   *
   * چرا پول قبل از رزرو: با درگاه، کاربر چند دقیقه بیرون از اپ است. اگر
   * اول رزرو می‌کردیم و او درگاه را رها می‌کرد، یک رزرو قطعیِ بی‌پول نزد
   * هتل‌یار می‌ماند. برگشت پول کاملاً داخل سیستم و آنی است، پس ریسکی ندارد.
   */
  async book(
    employeeId: string,
    dto: CreateBookingDto,
    options?: { publicOrigin?: string | null },
  ): Promise<UpgIntentCreated> {
    this.assertFutureDate(dto.checkin);

    const providerKey = sameProvider(dto.hotelId, dto.roomId);
    const passengers = hotelPassengers(dto, providerKey);

    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new NotFoundException('کارمند پیدا نشد');
    }

    const quote = await this.quote(
      employeeId,
      dto.hotelId,
      dto.roomId,
      dto.checkin,
      dto.nights,
      passengers.length,
      dto.childAges ?? [],
    );
    if (
      (dto.capacity != null || dto.expectedAmount != null) &&
      dto.expectedAmount !== quote.amount
    )
      throw new BadRequestException(
        'قیمت تغییر کرده است. پیش‌فاکتور را دوباره بررسی کنید',
      );

    const allowed = await this.prisma.walletAllocation.findMany({
      where: { employeeId, definition: { kind: 'TOURISM' } },
      select: { id: true },
    });
    const referenceNo = await this.nextReferenceNo();

    const intentId = await this.prisma.$transaction(async (tx) => {
      const booking = await tx.hotelBooking.create({
        data: {
          referenceNo,
          provider: providerKey,
          status: 'AWAITING_PAYMENT',
          employeeId,
          hotelId: quote.hotelId,
          hotelName: quote.hotelName,
          roomId: quote.room.roomId,
          roomType: quote.room.roomType,
          checkin: new Date(`${quote.checkin}T00:00:00Z`),
          nights: quote.nights,
          guestName: `${dto.guest.firstName} ${dto.guest.lastName}`,
          passengers,
          guestIdNo: dto.guest.nationalCode,
          guestFirstName: dto.guest.firstName,
          guestLastName: dto.guest.lastName,
          guestMobile: dto.guest.mobile,
          amount: BigInt(quote.amount),
          payable: BigInt(quote.amount),
        },
      });
      // تاریخ تولد فقط در دفترچهٔ مسافران می‌ماند و به تأمین‌کننده نمی‌رود
      if (dto.guest.nationalCode)
        await this.travelers.remember(employeeId, [dto.guest], tx);
      const intent = await this.upg.createIntent(
        {
          employeeId,
          purpose: 'HOTEL',
          targetId: booking.id,
          title: `رزرو ${quote.hotelName}`,
          subtitle: `${quote.room.roomType} — ${quote.nights} شب`,
          amount: quote.amount,
          allowedAllocationIds: allowed.map((allocation) => allocation.id),
          publicOrigin: options?.publicOrigin ?? null,
        },
        tx,
      );
      await tx.hotelBooking.update({
        where: { id: booking.id },
        data: { intentId: intent.id },
      });
      return intent.id;
    });

    return { intentId };
  }

  /**
   * نهایی‌سازی رزرو بعد از اینکه UPG پول را کسر کرد. هر خطایی یعنی رزرو
   * نشد؛ رزرو REJECTED می‌شود و UPG کل مبلغ را برمی‌گرداند.
   */
  async fulfillBooking(intent: PaymentIntent): Promise<void> {
    const booking = await this.prisma.hotelBooking.findUniqueOrThrow({
      where: { intentId: intent.id },
    });
    if (
      booking.refundedAmount != null ||
      booking.status === 'REJECTED' ||
      booking.status === 'CANCELED'
    )
      return;
    const providerKey = booking.provider as ProviderKey;
    const checkin = booking.checkin.toISOString().slice(0, 10);

    const reject = async (note: string) => {
      await this.prisma.hotelBooking.update({
        where: { id: booking.id },
        data: {
          status: 'REJECTED',
          statusNote: note,
          canceledAt: new Date(),
          // UPG بلافاصله بعد از همین خطا کل مبلغ را برمی‌گرداند
          refundedAmount: booking.amount,
          payable: 0n,
        },
      });
      return new BadRequestException(`${note}؛ مبلغ برگشت داده شد`);
    };

    if (providerBookingDisabled())
      throw await reject(PROVIDER_BOOKING_DISABLED_NOTE);

    // قیمت دوباره گرفته می‌شود — پرداخت ممکن است چند دقیقه طول کشیده باشد
    const passengers = booking.passengers as ReturnType<
      typeof hotelPassengers
    > | null;
    let quote: BookingQuote;
    try {
      quote = await this.quote(
        booking.employeeId,
        booking.hotelId,
        booking.roomId,
        checkin,
        booking.nights,
        passengers?.length ?? 1,
        passengers?.filter((g) => g.age < 12).map((g) => g.age) ?? [],
      );
    } catch {
      throw await reject('این اتاق دیگر در دسترس نیست');
    }
    if (BigInt(quote.amount) > booking.amount) {
      throw await reject('قیمت اتاق از زمان پیش‌فاکتور بیشتر شده است');
    }

    const reserved = await this.providers
      .byKey(providerKey)
      .reserve({
        hotelId: booking.hotelId,
        roomId: booking.roomId,
        checkin,
        nights: booking.nights,
        passengers: passengers ?? undefined,
        guest: {
          firstName: booking.guestFirstName ?? '',
          lastName: booking.guestLastName ?? '',
          nationalCode: booking.guestIdNo,
          mobile: booking.guestMobile ?? '',
        },
        referenceNo: booking.referenceNo,
      })
      .catch(async (error) => {
        this.logger.error(
          `رزرو ${booking.referenceNo} نزد ${PROVIDER_NAMES[providerKey]} شکست خورد`,
          error instanceof Error ? error.stack : String(error),
        );
        throw await reject('ثبت رزرو نزد هتل انجام نشد');
      });

    if (reserved.status === 'REJECTED') {
      await this.prisma.hotelBooking.update({
        where: { id: booking.id },
        data: { providerReserveId: reserved.reserveRef || null },
      });
      throw await reject(reserved.message ?? 'رزرو از سوی هتل پذیرفته نشد');
    }

    await this.prisma.hotelBooking.update({
      where: { id: booking.id },
      data: {
        status: reserved.status as BookingStatus,
        providerReserveId: reserved.reserveRef || null,
        holdExpiresAt: reserved.expiresAt,
        payable: BigInt(reserved.payable ?? quote.amount),
        statusNote: reserved.message,
      },
    });

    // HOLD یعنی اتاق فقط نگه داشته شده و تا وقتی نهایی نکنیم رزرو نیست
    let finalStatus = reserved.status as BookingStatus;
    if (reserved.status === 'HOLD') {
      finalStatus = await this.finalizeHold(
        booking.id,
        providerKey,
        reserved.reserveRef,
      );
    }

    if (finalStatus === 'REJECTED' || finalStatus === 'CANCELED') return;

    // ارزان‌تر شد: مابه‌التفاوت همین حالا برمی‌گردد
    const saving = booking.amount - BigInt(quote.amount);
    if (saving > 0n) {
      await this.prisma.$transaction(async (tx) => {
        await this.upg.refund(
          intent.id,
          saving,
          `کاهش قیمت رزرو ${booking.hotelName} — پیگیری ${booking.referenceNo}`,
          tx,
        );
        await tx.hotelBooking.update({
          where: { id: booking.id },
          data: { amount: BigInt(quote.amount) },
        });
      });
    }

    if (finalStatus === 'CONFIRMED') {
      notifyEmployeeSms(
        this.prisma,
        this.sms,
        booking.employeeId,
        tourismSms('HOTEL_CONFIRMED', booking.referenceNo),
      );
    } else if (finalStatus === 'PENDING') {
      notifyEmployeeSms(
        this.prisma,
        this.sms,
        booking.employeeId,
        tourismSms('HOTEL_PENDING', booking.referenceNo),
      );
    }
  }

  /** پرداخت انجام نشد (انقضا/انصراف) — رزرو هرگز سراغ تأمین‌کننده نرفته بود */
  async abandonBooking(intent: PaymentIntent): Promise<void> {
    await this.prisma.hotelBooking.deleteMany({
      where: { intentId: intent.id, status: 'AWAITING_PAYMENT' },
    });
  }

  /**
   * آخرین مشخصات یکتای مسافرانی که این کارمند قبلاً برایشان رزرو کرده است.
   * رزروهای قدیمی که شمارهٔ موبایل نداشتند عمداً برگردانده نمی‌شوند، چون فرم
   * کامل رزرو را نمی‌توان با دادهٔ ناقص پر کرد.
   */
  async previousTravelers(employeeId: string): Promise<PreviousTraveler[]> {
    return this.travelers.recent(employeeId);
  }

  async createTraveler(
    employeeId: string,
    input: SaveTravelerInput,
  ): Promise<PreviousTraveler> {
    return this.travelers.create(employeeId, input);
  }

  async updateTraveler(
    employeeId: string,
    id: string,
    input: SaveTravelerInput,
  ): Promise<PreviousTraveler> {
    return this.travelers.update(employeeId, id, input);
  }

  async deleteTraveler(
    employeeId: string,
    id: string,
  ): Promise<{ ok: boolean }> {
    return this.travelers.remove(employeeId, id);
  }

  /**
   * نهایی‌سازی رزروِ HOLD بعد از کسر اعتبار.
   *
   * اگر این مرحله شکست بخورد، اعتبار کم شده ولی رزروی نداریم — پس **پول برگشت
   * می‌خورد** و رزرو REJECTED می‌شود. رزروِ نگه‌داشته‌شده نزد تأمین‌کننده خودش
   * با پایان مهلت آزاد می‌شود، پس چیزی معلق نمی‌ماند.
   */
  private async finalizeHold(
    bookingId: string,
    providerKey: ProviderKey,
    reserveRef: string,
  ): Promise<BookingStatus> {
    try {
      const confirmed = await this.providers
        .byKey(providerKey)
        .confirm(reserveRef);

      if (confirmed.status === 'REJECTED')
        throw new BadRequestException('رزرو از سوی هتل رد شد');
      await this.prisma.hotelBooking.update({
        where: { id: bookingId },
        data: { status: confirmed.status, holdExpiresAt: null },
      });
      return confirmed.status;
    } catch (error) {
      this.logger.error(
        `نهایی‌سازی رزرو ${bookingId} نزد ${PROVIDER_NAMES[providerKey]} شکست خورد — اعتبار برگشت داده می‌شود`,
        error instanceof Error ? error.stack : String(error),
      );
      const booking = await this.prisma.hotelBooking.findUniqueOrThrow({
        where: { id: bookingId },
      });
      const claim = await this.prisma.hotelBooking.updateMany({
        where: { id: bookingId, status: 'HOLD', refundedAmount: null },
        data: {
          status: 'REJECTED',
          canceledAt: new Date(),
          holdExpiresAt: null,
          statusNote: 'نهایی‌سازی رزرو نزد هتل انجام نشد',
          refundedAmount: booking.amount,
          payable: 0n,
        },
      });
      if (claim.count === 1)
        throw new HotelHoldRejected(booking.hotelName, booking.referenceNo);

      // Another transition won. Never trigger a second UPG refund.
      const current = await this.prisma.hotelBooking.findUniqueOrThrow({
        where: { id: bookingId },
      });
      return current.status;
    }
  }

  /** رزروهای کارمند، تازه‌ترین اول */
  async myBookings(employeeId: string): Promise<BookingReceipt[]> {
    // رزروی که پرداختش هنوز انجام نشده در فهرست نیست
    const bookings = await this.prisma.hotelBooking.findMany({
      where: {
        employeeId,
        OR: [
          { transactionId: { not: null } },
          { intentId: { not: null }, status: { not: 'AWAITING_PAYMENT' } },
        ],
      },
      include: {
        allocation: { include: { definition: true } },
        cancelRequests: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const wallets = await this.tourismWallets(employeeId);
    const tourismRemaining = wallets.reduce((sum, w) => sum + w.max, 0);

    return Promise.all(
      bookings.map(async (booking) => {
        const checkin = booking.checkin.toISOString().slice(0, 10);
        // رزروهای قبل از UPG یک کیف پول داشتند؛ رزروهای UPG ممکن است از
        // چند منبع (اعتبار + کارت) پرداخت شده باشند
        const walletName = booking.allocation
          ? booking.allocation.definition.name
          : await this.paidWith(booking.intentId);
        const remaining = booking.allocation
          ? Number(booking.allocation.cap - booking.allocation.spent)
          : tourismRemaining;
        return {
          ...this.receipt(
            booking,
            walletName,
            remaining,
            checkin,
            addDays(checkin, booking.nights),
          ),
          cancelRequest: toCancelInfo(booking.cancelRequests[0]),
        };
      }),
    );
  }

  private async paidWith(intentId: string | null): Promise<string> {
    if (!intentId) return '';
    const sources = await this.upg.paidSources(intentId);
    return [...new Set(sources.map((source) => source.name))].join(' + ');
  }

  private receipt(
    booking: {
      id: string;
      providerReserveId?: string | null;
      referenceNo: string;
      provider: string;
      status: string;
      hotelName: string;
      roomType: string;
      nights: number;
      guestName: string;
      amount: bigint;
      statusNote?: string | null;
      refundedAmount?: bigint | null;
      cancellationFee?: bigint | null;
      holdExpiresAt?: Date | null;
      createdAt: Date;
    },
    walletName: string,
    remainingAfter: number,
    checkin: string,
    checkout: string,
  ): BookingReceipt {
    return {
      id: booking.id,
      referenceNo: booking.referenceNo,
      providerReserveId: employeeHotelCode(booking.providerReserveId),
      status: booking.status as BookingStatus,
      providerName: '',
      hotelName: sanitizeEmployeeStatusNote(booking.hotelName) ?? 'هتل',
      roomType: sanitizeEmployeeStatusNote(booking.roomType) ?? 'اتاق',
      checkin,
      checkout,
      nights: booking.nights,
      guestName: booking.guestName,
      amount: Number(booking.amount),
      walletName: sanitizeEmployeeStatusNote(walletName) ?? 'کیف پول',
      remainingAfter,
      statusNote: sanitizeEmployeeStatusNote(booking.statusNote),
      refundedAmount:
        booking.refundedAmount == null ? null : Number(booking.refundedAmount),
      cancellationFee:
        booking.cancellationFee == null
          ? null
          : Number(booking.cancellationFee),
      holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
      createdAt: booking.createdAt.toISOString(),
    };
  }

  /** کیف‌پول‌های گردشگری فعال و دارای مانده */
  private async tourismWallets(employeeId: string): Promise<TourismWallet[]> {
    const allocations = await this.prisma.walletAllocation.findMany({
      where: {
        employeeId,
        isActive: true,
        expiresAt: { gt: new Date() },
        definition: { isActive: true, kind: 'TOURISM' },
      },
      include: { definition: true },
      orderBy: { expiresAt: 'asc' },
    });

    return allocations
      .map((allocation) => ({
        allocationId: allocation.id,
        name: allocation.definition.name,
        icon: allocation.definition.icon,
        max: Number(allocation.cap - allocation.spent),
        expiresAt: allocation.expiresAt.toISOString(),
      }))
      .filter((wallet) => wallet.max > 0);
  }

  private assertFutureDate(checkin: string): void {
    const today = new Date().toISOString().slice(0, 10);
    if (checkin < today) {
      throw new BadRequestException('تاریخ ورود نمی‌تواند قبل از امروز باشد');
    }
  }

  /** شمارهٔ پیگیری ۸ رقمی — همان کدی که به تأمین‌کننده می‌رود */
  private async nextReferenceNo(): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = String(randomInt(10_000_000, 100_000_000));
      const clash = await this.prisma.hotelBooking.findUnique({
        where: { referenceNo: candidate },
        select: { id: true },
      });
      if (!clash) {
        return candidate;
      }
    }
    throw new BadRequestException('ثبت رزرو ناموفق بود؛ دوباره تلاش کنید');
  }

  /**
   * اجرای یک عملیات کاتالوگ که شکستش نباید کل نتیجه را از بین ببرد.
   *
   * فقط برای خواندن است — هیچ‌وقت دور رزرو یا کسر اعتبار نمی‌پیچد، چون آنجا
   * «بی‌صدا خالی برگرد» دقیقاً همان چیزی است که نباید بشود.
   */
  private async safe<T>(
    providerKey: ProviderKey,
    operation: () => Promise<T[]>,
  ): Promise<T[]> {
    try {
      return await operation();
    } catch (error) {
      this.logger.error(
        `درخواست به ${PROVIDER_NAMES[providerKey]} ناموفق بود`,
        error instanceof Error ? error.stack : String(error),
      );
      return [];
    }
  }
}

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** کارت فهرست از نتیجهٔ جست‌وجوی تاریخ‌دار — «از …» ارزان‌ترین اتاق است */
function cardOf(
  availability: HotelAvailability,
  cityId: string,
  cityName: string,
): HotelCard {
  return {
    id: availability.hotelId,
    name: availability.hotelName,
    rate: availability.rate ?? 0,
    type: availability.type ?? '',
    cityId,
    cityName,
    address: availability.address ?? '',
    photo: availability.photo ?? null,
    rooms: availability.rooms,
    fromPrice: Math.min(...availability.rooms.map((room) => room.price)),
  };
}
