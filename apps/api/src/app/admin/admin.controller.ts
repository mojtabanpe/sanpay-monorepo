import {
  BadRequestException,
  Body,
  Delete,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  AVATAR_MAX_BYTES,
  AvatarService,
  type UploadedImage,
} from '../avatars/avatar.service';
import { SmsService } from '../auth/sms.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminCompaniesService } from './admin-companies.service';
import { AdminSiteCostsService } from './admin-site-costs.service';
import { AdminEmployeesService } from './admin-employees.service';
import { AdminJwtGuard, AdminRequest } from './admin-jwt.guard';
import { AdminReportsService } from './admin-reports.service';
import { AdminTourismSplitService } from './admin-tourism-split.service';
import { AdminStoresService } from './admin-stores.service';
import { AdminWalletsService } from './admin-wallets.service';
import {
  AdjustAllocationDto,
  TopUpAllocationDto,
  AdminLoginDto,
  BookingQueryDto,
  BulkAllocateDto,
  ChangeAdminPasswordDto,
  TestSmsDto,
  CreateAdminDto,
  CreateAllocationDto,
  CreateCompanyDto,
  CreateEmployeeDto,
  ImportEmployeesDto,
  CreateStoreDto,
  CreateWalletDefinitionDto,
  FlightBookingQueryDto,
  TourismSplitQueryDto,
  ListQueryDto,
  PaymentQueryDto,
  SetPasswordDto,
  UpdateAdminDto,
  UpdateAllocationDto,
  UpdateCompanyDto,
  UpdateEmployeeDto,
  UpdateStoreDto,
  UpdateWalletDefinitionDto,
  DeleteWalletDefinitionDto,
} from './dto/admin.dto';
import {
  CreateSiteCostDto,
  SiteCostQueryDto,
  UpdateSiteCostDto,
} from './dto/site-cost.dto';
import { UpdateHotelProvidersDto } from './dto/hotel-providers.dto';
import { AdminAccess, AnyAdminPermission } from './permissions.decorator';
import { Roles, WRITE_ROLES } from './roles.decorator';
import { HotelProviderSettingsService } from '../tourism/hotel-provider-settings.service';
import { HotelProviderRouter } from '../tourism/providers/hotel-provider.router';

/** ورود داشبورد — تنها مسیر بدون توکن مدیر */
@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly auth: AdminAuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: AdminLoginDto, @Req() req: AdminRequest) {
    return this.auth.login(dto.username, dto.password, req);
  }

  @Get('me')
  @UseGuards(AdminJwtGuard)
  me(@Req() request: AdminRequest) {
    return this.auth.profile(request.admin.sub);
  }

  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminJwtGuard)
  changePassword(
    @Req() request: AdminRequest,
    @Body() dto: ChangeAdminPasswordDto,
  ) {
    return this.auth.changePassword(
      request.admin.sub,
      dto.currentPassword,
      dto.newPassword,
    );
  }
}

/** تنظیمات و ابزارهای آزمایشی پنل مدیریت */
@Controller('admin/settings')
@UseGuards(AdminJwtGuard)
@Roles(...WRITE_ROLES)
export class AdminSettingsController {
  constructor(private readonly sms: SmsService) {}

  @Post('test-sms')
  @HttpCode(HttpStatus.OK)
  testSms(@Body() dto: TestSmsDto) {
    const phone = dto?.phone?.trim() ?? '';
    if (!/^09\d{9}$/.test(phone)) {
      throw new BadRequestException(
        'شماره موبایل باید ۱۱ رقم و با 09 شروع شود',
      );
    }
    return this.sms.sendTestPlainText(phone);
  }
}

/** کاربران داشبورد — فقط مدیر ارشد */
@Controller('admin/admins')
@UseGuards(AdminJwtGuard)
@Roles('SUPER_ADMIN')
export class AdminUsersController {
  constructor(private readonly auth: AdminAuthService) {}

  @Get()
  list() {
    return this.auth.list();
  }

  @Post()
  create(@Body() dto: CreateAdminDto) {
    return this.auth.create(dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateAdminDto) {
    return this.auth.update(id, dto);
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.OK)
  resetPassword(@Param('id') id: string, @Body() dto: SetPasswordDto) {
    return this.auth.resetPassword(id, dto.password);
  }
}

@Controller('admin/companies')
@UseGuards(AdminJwtGuard)
@AdminAccess('companies')
export class AdminCompaniesController {
  constructor(private readonly companies: AdminCompaniesService) {}

  @AnyAdminPermission(
    'companies:read',
    'employees:read',
    'wallets:read',
    'payments:read',
  )
  @Get()
  list(@Query() query: ListQueryDto) {
    return this.companies.list(query);
  }

  @Post()
  @Roles(...WRITE_ROLES)
  create(@Body() dto: CreateCompanyDto) {
    return this.companies.create(dto);
  }

  @Patch(':id')
  @Roles(...WRITE_ROLES)
  update(@Param('id') id: string, @Body() dto: UpdateCompanyDto) {
    return this.companies.update(id, dto);
  }
}

@Controller('admin/employees')
@UseGuards(AdminJwtGuard)
@AdminAccess('employees')
export class AdminEmployeesController {
  constructor(
    private readonly employees: AdminEmployeesService,
    private readonly avatars: AvatarService,
  ) {}

  /** عکس پروفایل کارمند — فیلد multipart `file`، حداکثر ۲MB، JPEG/PNG/WebP */
  @Post(':id/avatar')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE_ROLES)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: AVATAR_MAX_BYTES, files: 1 },
    }),
  )
  setAvatar(@Param('id') id: string, @UploadedFile() file: UploadedImage) {
    return this.avatars.set(id, file);
  }

  @Delete(':id/avatar')
  @Roles(...WRITE_ROLES)
  removeAvatar(@Param('id') id: string) {
    return this.avatars.remove(id);
  }

  @Get()
  @AnyAdminPermission('employees:read', 'wallets:read')
  list(@Query() query: ListQueryDto) {
    return this.employees.list(query);
  }

  @Get('export.xlsx')
  async excel(@Query() query: ListQueryDto) {
    return xlsxFile(
      await this.employees.excel(query),
      `sanpay-employees-${new Date().toISOString().slice(0, 10)}.xlsx`,
    );
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.employees.detail(id);
  }

  @Post()
  @Roles(...WRITE_ROLES)
  create(@Body() dto: CreateEmployeeDto) {
    return this.employees.create(dto);
  }

  @Post('import')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE_ROLES)
  import(@Body() dto: ImportEmployeesDto) {
    return this.employees.import(dto);
  }

  @Patch(':id')
  @Roles(...WRITE_ROLES)
  update(@Param('id') id: string, @Body() dto: UpdateEmployeeDto) {
    return this.employees.update(id, dto);
  }

  @Delete(':id')
  @Roles(...WRITE_ROLES)
  remove(@Param('id') id: string) {
    return this.employees.remove(id);
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE_ROLES)
  resetPassword(@Param('id') id: string, @Body() dto: SetPasswordDto) {
    return this.employees.resetPassword(id, dto.password);
  }

  @AdminAccess('wallets')
  @Post(':id/allocations')
  @Roles(...WRITE_ROLES)
  addAllocation(@Param('id') id: string, @Body() dto: CreateAllocationDto) {
    return this.employees.addAllocation(id, dto);
  }
}

@Controller('admin/allocations')
@UseGuards(AdminJwtGuard)
@Roles(...WRITE_ROLES)
@AdminAccess('wallets')
export class AdminAllocationsController {
  constructor(private readonly employees: AdminEmployeesService) {}

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateAllocationDto) {
    return this.employees.updateAllocation(id, dto);
  }

  @Post(':id/top-up')
  @HttpCode(HttpStatus.OK)
  topUp(@Param('id') id: string, @Body() dto: TopUpAllocationDto) {
    return this.employees.topUpAllocation(id, dto.amount);
  }

  @Post(':id/adjust')
  @HttpCode(HttpStatus.OK)
  adjust(@Param('id') id: string, @Body() dto: AdjustAllocationDto) {
    return this.employees.adjustAllocation(id, dto.amount, dto.note);
  }
}

@Controller('admin/stores')
@UseGuards(AdminJwtGuard)
@AdminAccess('stores')
export class AdminStoresController {
  constructor(private readonly stores: AdminStoresService) {}

  @Get()
  @AnyAdminPermission('stores:read', 'wallets:read', 'payments:read')
  list(@Query() query: ListQueryDto) {
    return this.stores.list(query);
  }

  @Get(':id')
  one(@Param('id') id: string) {
    return this.stores.one(id);
  }

  @Post()
  @Roles(...WRITE_ROLES)
  create(@Body() dto: CreateStoreDto) {
    return this.stores.create(dto);
  }

  @Patch(':id')
  @Roles(...WRITE_ROLES)
  update(@Param('id') id: string, @Body() dto: UpdateStoreDto) {
    return this.stores.update(id, dto);
  }

  @Delete(':id')
  @Roles(...WRITE_ROLES)
  remove(@Param('id') id: string) {
    return this.stores.remove(id);
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE_ROLES)
  resetPassword(@Param('id') id: string, @Body() dto: SetPasswordDto) {
    return this.stores.resetPassword(id, dto.password);
  }
}

@Controller('admin/wallet-definitions')
@UseGuards(AdminJwtGuard)
@AdminAccess('wallets')
export class AdminWalletsController {
  constructor(private readonly wallets: AdminWalletsService) {}

  @Get()
  @AnyAdminPermission('wallets:read', 'employees:read', 'payments:read')
  list(@Query() query: ListQueryDto) {
    return this.wallets.list(query);
  }

  @Post()
  @Roles(...WRITE_ROLES)
  create(@Body() dto: CreateWalletDefinitionDto) {
    return this.wallets.create(dto);
  }

  @Patch(':id')
  @Roles(...WRITE_ROLES)
  update(@Param('id') id: string, @Body() dto: UpdateWalletDefinitionDto) {
    return this.wallets.update(id, dto);
  }

  @Post('bulk-allocate')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE_ROLES)
  bulkAllocate(@Body() dto: BulkAllocateDto) {
    return this.wallets.bulkAllocate(dto);
  }

  /** حذف کیف پول فقط برای سوپر ادمین — اعتبار باقی‌ماندهٔ کارمندان از بین می‌رود */
  @Get(':id/deletion-preview')
  @Roles('SUPER_ADMIN')
  deletionPreview(@Param('id') id: string) {
    return this.wallets.deletionPreview(id);
  }

  @Delete(':id')
  @Roles('SUPER_ADMIN')
  remove(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @Body() dto: DeleteWalletDefinitionDto,
  ) {
    return this.wallets.remove(id, dto.note, request.admin.sub);
  }
}

@Controller('admin')
@UseGuards(AdminJwtGuard)
export class AdminReportsController {
  constructor(
    private readonly reports: AdminReportsService,
    private readonly tourismSplit: AdminTourismSplitService,
  ) {}

  @AdminAccess('overview')
  @Get('overview')
  overview() {
    return this.reports.overview();
  }

  @AdminAccess('payments')
  @Get('payments')
  payments(@Query() query: PaymentQueryDto) {
    return this.reports.payments(query);
  }

  @AdminAccess('payments')
  @Get('payments.xlsx')
  async paymentsExcel(@Query() query: PaymentQueryDto) {
    // StreamableFile، نه Buffer خام: Nest یک Buffer برگشتی را JSON می‌کند و
    // فایل دانلودی باز نمی‌شود
    return xlsxFile(
      await this.reports.paymentsExcel(query),
      `sanpay-payments-${new Date().toISOString().slice(0, 10)}.xlsx`,
    );
  }

  @AdminAccess('bookings')
  @Get('bookings')
  bookings(@Query() query: BookingQueryDto) {
    return this.reports.bookings(query);
  }

  @AdminAccess('tourism-split')
  @Get('tourism-split')
  tourismSplitReport(@Query() query: TourismSplitQueryDto) {
    return this.tourismSplit.report(query);
  }

  @AdminAccess('tourism-split')
  @Get('tourism-split.xlsx')
  async tourismSplitExcel(@Query() query: TourismSplitQueryDto) {
    // StreamableFile، نه Buffer خام: Nest یک Buffer برگشتی را JSON می‌کند و
    // فایل دانلودی باز نمی‌شود
    return xlsxFile(
      await this.tourismSplit.excel(query),
      `sanpay-tourism-split-${new Date().toISOString().slice(0, 10)}.xlsx`,
    );
  }

  @AdminAccess('flight-bookings')
  @Get('flight-bookings')
  flightBookings(@Query() query: FlightBookingQueryDto) {
    return this.reports.flightBookings(query);
  }
}

/**
 * «هزینه‌های سایت» — دورهٔ تضمین/پشتیبانی — فقط مدیر ارشد.
 * بدون نشست 401 و برای هر نقش غیر از SUPER_ADMIN حتماً 403.
 * ثبت تغییرات در AdminAuditLog توسط AdminAuditInterceptor + تریگر دیتابیس انجام می‌شود.
 */
@Controller('admin/site-costs')
@UseGuards(AdminJwtGuard)
@Roles('SUPER_ADMIN')
export class AdminSiteCostsController {
  constructor(private readonly siteCosts: AdminSiteCostsService) {}

  @Get()
  list(@Query() query: SiteCostQueryDto) {
    return this.siteCosts.list(query);
  }

  @Post()
  create(@Body() dto: CreateSiteCostDto) {
    return this.siteCosts.create(dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateSiteCostDto) {
    return this.siteCosts.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.siteCosts.remove(id);
  }
}

/**
/** «تأمین‌کنندگان هتل» — مسیریابی بین دو تأمین‌کننده؛ فقط در پنل ادمین قابل ویرایش است.
 *
 * GET is available to every signed-in admin; PUT/PATCH is limited to
 * SUPER_ADMIN/ADMIN (VIEWER gets 403), matching the other management sections.
 * Writes are recorded in AdminAuditLog by the database trigger
 * (capture_admin_write on HotelProviderSetting) via AdminAuditInterceptor.
 */
@Controller('admin/tourism/hotel-providers')
@UseGuards(AdminJwtGuard)
export class AdminHotelProvidersController {
  constructor(
    private readonly settings: HotelProviderSettingsService,
    private readonly router: HotelProviderRouter,
  ) {}

  /** Current settings + the selectable city list (disabled providers are not called). */
  @Get()
  async get() {
    const [settings, cities] = await Promise.all([
      this.settings.resolve(),
      this.router.cityOptions(),
    ]);
    return { settings, cities };
  }

  @Put()
  @Patch()
  @Roles(...WRITE_ROLES)
  async update(@Body() dto: UpdateHotelProvidersDto) {
    return this.settings.save(dto);
  }
}

function xlsxFile(content: Buffer, filename: string): StreamableFile {
  return new StreamableFile(content, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    disposition: `attachment; filename="${filename}"`,
  });
}
