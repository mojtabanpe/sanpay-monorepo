import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IsHexadecimal, Length } from 'class-validator';
import { AdminJwtGuard, AdminRequest } from '../admin/admin-jwt.guard';
import {
  AdminAccess,
  AnyAdminPermission,
} from '../admin/permissions.decorator';
import { Roles, WRITE_ROLES } from '../admin/roles.decorator';
import { HotelRefundService } from './hotel-refund.service';

export class HotelRefundDto {
  /** اثر انگشت پیش‌نمایشی که ادمین دید و تأیید کرد */
  @IsHexadecimal()
  @Length(64, 64)
  fingerprint!: string;
}

/**
 * پنل استرداد رزرو هتل در ادمین (رزرو هتل ← استعلام/استرداد).
 * شناسه: شمارهٔ پیگیری ما یا شناسهٔ رزرو هتل‌یار.
 */
@Controller('admin/hotel-bookings')
@UseGuards(AdminJwtGuard)
export class HotelRefundController {
  constructor(private readonly refunds: HotelRefundService) {}

  /** فقط خواندنی — نه DB تغییر می‌کند نه هتل‌یار (فقط report) */
  @AnyAdminPermission('bookings:read', 'upg-review:read')
  @Get(':ref/refund-preview')
  preview(@Param('ref') ref: string) {
    return this.refunds.preview(ref);
  }

  @AdminAccess('upg-review')
  @Post(':ref/refund')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE_ROLES)
  refund(
    @Param('ref') ref: string,
    @Body() dto: HotelRefundDto,
    @Req() request: AdminRequest,
  ) {
    return this.refunds.execute(ref, dto.fingerprint, request.admin);
  }
}
