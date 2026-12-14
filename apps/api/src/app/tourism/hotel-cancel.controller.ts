import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { HotelCancelRequestStatus } from '@sanpay/models';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AdminJwtGuard, AdminRequest } from '../admin/admin-jwt.guard';
import { AdminAccess } from '../admin/permissions.decorator';
import { Roles, WRITE_ROLES } from '../admin/roles.decorator';
import { HotelCancelService } from './hotel-cancel.service';

const STATUSES: HotelCancelRequestStatus[] = [
  'PENDING',
  'APPROVED',
  'REJECTED',
];

export class HotelCancelListQuery {
  @IsOptional()
  @IsIn(STATUSES)
  status?: HotelCancelRequestStatus;
}

export class HotelCancelApproveDto {
  /** مبلغی که تأمین‌کننده برمی‌گرداند (ریال) */
  @IsInt()
  @Min(0)
  refund!: number;

  @IsString()
  @MinLength(3)
  @MaxLength(200)
  note!: string;
}

export class HotelCancelRejectDto {
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  note!: string;
}

@Controller('admin/hotel-cancel-requests')
@UseGuards(AdminJwtGuard)
@AdminAccess('hotel-cancel-requests')
export class HotelCancelAdminController {
  constructor(private readonly cancels: HotelCancelService) {}

  @Get()
  list(@Query() query: HotelCancelListQuery) {
    return this.cancels.adminList(query.status);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE_ROLES)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: HotelCancelApproveDto,
    @Req() request: AdminRequest,
  ) {
    return this.cancels.approve(id, request.admin.sub, dto.refund, dto.note);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE_ROLES)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: HotelCancelRejectDto,
    @Req() request: AdminRequest,
  ) {
    return this.cancels.reject(id, request.admin.sub, dto.note);
  }
}
