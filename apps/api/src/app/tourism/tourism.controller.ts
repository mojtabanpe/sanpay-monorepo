import { HotelyarStatusSync } from './hotelyar-status-sync.service';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  BookingCancelRequestInfo,
  BookingQuote,
  BookingReceipt,
  UpgIntentCreated,
  HotelAvailability,
  HotelDetail,
  HotelPage,
  HotelSummary,
  PreviousTraveler,
  TourismCity,
} from '@sanpay/models';
import { Request } from 'express';
import { JwtPayload } from '../auth/auth.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  CreateBookingDto,
  HotelPageDto,
  SaveTravelerDto,
  SearchHotelsDto,
} from './dto/tourism.dto';
import { employeePublicOriginFromRequest } from '../upg/employee-public-url';
import { TourismService } from './tourism.service';
import { VoucherService, pdfFile } from './voucher/voucher.service';
import { HotelCancelService } from './hotel-cancel.service';

@Controller('tourism')
@UseGuards(JwtAuthGuard)
export class TourismController {
  constructor(
    private readonly tourism: TourismService,
    private readonly vouchers: VoucherService,
    private readonly sync: HotelyarStatusSync,
    private readonly cancels: HotelCancelService,
  ) {}

  @Get('cities')
  cities(): Promise<TourismCity[]> {
    return this.tourism.cities();
  }

  /** `cityId` نداده = همهٔ شهرها */
  @Get('hotels')
  hotels(@Query('cityId') cityId?: string): Promise<HotelSummary[]> {
    return this.tourism.hotels(cityId || null);
  }

  /** فهرست صفحه‌بندی‌شده — فیلتر و مرتب‌سازی سمت سرور، روی کل نتیجه */
  @Post('hotels/page')
  @HttpCode(HttpStatus.OK)
  hotelPage(@Body() dto: HotelPageDto): Promise<HotelPage> {
    return this.tourism.hotelPage(dto);
  }

  @Get('hotels/:hotelId')
  hotel(@Param('hotelId') hotelId: string): Promise<HotelDetail> {
    return this.tourism.hotel(hotelId);
  }

  /** جست‌وجوی اتاق خالی — POST چون فیلترها بدنه‌دار و غیرقابل کش هستند */
  @Post('search')
  search(@Body() dto: SearchHotelsDto): Promise<HotelAvailability[]> {
    return this.tourism.search(dto);
  }

  /** پیش‌فاکتور یک اتاق + کیف‌پول‌های گردشگری قابل استفاده */
  @Get('quote')
  quote(
    @Req() request: Request,
    @Query('hotelId') hotelId: string,
    @Query('roomId') roomId: string,
    @Query('checkin') checkin: string,
    @Query('nights', ParseIntPipe) nights: number,
    @Query('capacity') capacity = '1',
    @Query('childAges') childAges = '',
  ): Promise<BookingQuote> {
    return this.tourism.quote(
      employeeId(request),
      hotelId,
      roomId,
      checkin,
      nights,
      Number(capacity),
      childAges === ''
        ? []
        : String(childAges)
            .split(',')
            .map((a) => (/^\d+$/.test(a) ? Number(a) : NaN)),
    );
  }

  @Post('bookings')
  book(
    @Req() request: Request,
    @Body() dto: CreateBookingDto,
  ): Promise<UpgIntentCreated> {
    return this.tourism.book(employeeId(request), dto, {
      publicOrigin: employeePublicOriginFromRequest(request),
    });
  }

  @Post('bookings/:id/refresh')
  @HttpCode(200)
  refresh(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.sync.refresh(employeeId(request), id);
  }

  @Get('bookings')
  myBookings(@Req() request: Request): Promise<BookingReceipt[]> {
    return this.tourism.myBookings(employeeId(request));
  }

  /** رسید PDF رزرو قطعی هتل — فقط رزرو خود کارمند */
  @Get('bookings/:id/voucher')
  async voucher(
    @Req() request: Request,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<StreamableFile> {
    const file = await this.vouchers.hotelVoucher(employeeId(request), id);
    return pdfFile(file.pdf, file.fileName);
  }

  /**
   * درخواست کنسلی رزرو قطعی هتل — رزرو «در حال کنسل شدن» می‌شود و
   * پذیرش جریمه یا انصراف با تصمیم کارمند انجام می‌شود.
   */
  @Post('bookings/:id/cancel-decision')
  cancelDecision(
    @Req() request: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('accept') accept: unknown,
    @Body('penalty') penalty: unknown,
    @Body('createdAt') createdAt: unknown,
  ) {
    return this.cancels.decide(
      employeeId(request),
      id,
      accept,
      penalty,
      createdAt,
    );
  }

  @Post('bookings/:id/cancel-request')
  requestCancel(
    @Req() request: Request,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<BookingCancelRequestInfo> {
    return this.cancels.request(employeeId(request), id);
  }

  @Get('travelers')
  previousTravelers(@Req() request: Request): Promise<PreviousTraveler[]> {
    return this.tourism.previousTravelers(employeeId(request));
  }

  @Post('travelers')
  createTraveler(
    @Req() request: Request,
    @Body() dto: SaveTravelerDto,
  ): Promise<PreviousTraveler> {
    return this.tourism.createTraveler(employeeId(request), dto);
  }

  @Patch('travelers/:id')
  updateTraveler(
    @Req() request: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveTravelerDto,
  ): Promise<PreviousTraveler> {
    return this.tourism.updateTraveler(employeeId(request), id, dto);
  }

  @Delete('travelers/:id')
  deleteTraveler(
    @Req() request: Request,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ ok: boolean }> {
    return this.tourism.deleteTraveler(employeeId(request), id);
  }
}

function employeeId(request: Request): string {
  return (request as Request & { user: JwtPayload }).user.sub;
}
