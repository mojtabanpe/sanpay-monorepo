import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtPayload } from '../../auth/auth.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { BookFlightDto, QuoteFlightDto, SearchFlightsDto } from './flights.dto';
import { employeePublicOriginFromRequest } from '../../upg/employee-public-url';
import { FlightsService } from './flights.service';
import { VoucherService, pdfFile } from '../voucher/voucher.service';

@Controller('tourism/flights')
@UseGuards(JwtAuthGuard)
export class FlightsController {
  constructor(
    private readonly flights: FlightsService,
    private readonly vouchers: VoucherService,
  ) {}
  @Get('airports') airports() {
    return this.flights.airports();
  }
  @Post('search') search(@Body() dto: SearchFlightsDto) {
    return this.flights.search(dto);
  }
  @Post('quote') quote(@Req() req: Request, @Body() dto: QuoteFlightDto) {
    return this.flights.quote(employeeId(req), dto);
  }
  @Post('bookings') book(@Req() req: Request, @Body() dto: BookFlightDto) {
    return this.flights.book(employeeId(req), dto, {
      publicOrigin: employeePublicOriginFromRequest(req),
    });
  }
  @Post('bookings/:id/cancel-request')
  cancelRequest(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('note') note: unknown,
  ) {
    return this.flights.requestCancellation(employeeId(req), id, note ?? '');
  }
  /**
   * تصمیم کارمند دربارهٔ جریمهٔ کنسلی (پذیرش/انصراف) — مثل هتل:
   * فقط در فاز QUOTE با همان مبلغ و همان درخواستِ ثبت‌شده.
   */
  @Post('bookings/:id/cancel-decision')
  cancelDecision(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('accept') accept: unknown,
    @Body('penalty') penalty: unknown,
    @Body('createdAt') createdAt: unknown,
  ) {
    return this.flights.decideCancellation(
      employeeId(req),
      id,
      accept,
      penalty,
      createdAt,
    );
  }
  @Get('bookings') bookings(@Req() req: Request) {
    return this.flights.myBookings(employeeId(req));
  }
  @Get('bookings/:id') receipt(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.flights.receipt(employeeId(req), id);
  }
  /** بلیت PDF رزرو صادرشده — فقط رزرو خود کارمند */
  @Get('bookings/:id/ticket') async ticket(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<StreamableFile> {
    const file = await this.vouchers.flightTicket(employeeId(req), id);
    return pdfFile(file.pdf, file.fileName);
  }
}
function employeeId(req: Request): string {
  return (req as Request & { user: JwtPayload }).user.sub;
}
