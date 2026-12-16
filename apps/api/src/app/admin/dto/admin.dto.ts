import { ADMIN_PERMISSIONS, AdminPermission } from '@sanpay/models';
import { Type } from 'class-transformer';
import {
  IsArray,
  ArrayMaxSize,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
  MaxLength,
  ValidateNested,
  ValidateIf,
} from 'class-validator';

const WALLET_KINDS = ['CREDIT', 'RATION', 'TOURISM'] as const;
/**
 * نقش‌هایی که از داشبورد قابل انتخاب‌اند. مدیر ارشد فقط با
 * `pnpm admin:create-super` روی سرور ساخته می‌شود و از داشبورد تغییر نمی‌کند.
 */
const MANAGEABLE_ADMIN_ROLES = ['ADMIN', 'VIEWER'] as const;
const ORGANIZATIONAL_RANKS = [
  'CEO',
  'MANAGER',
  'DEPUTY',
  'HEAD',
  'EMPLOYEE',
  'EMPLOYEE_SPOUSE',
] as const;

export class AdminLoginDto {
  @IsString()
  @IsNotEmpty()
  username!: string;

  @IsString()
  @MinLength(6)
  password!: string;
}

export class ChangeAdminPasswordDto {
  @IsString()
  @IsNotEmpty()
  currentPassword!: string;

  @IsString()
  @MinLength(8)
  newPassword!: string;
}

export class TestSmsDto {
  @IsString()
  @Matches(/^09\d{9}$/, {
    message: 'شماره موبایل باید ۱۱ رقم و با 09 شروع شود',
  })
  phone!: string;
}

export class CreateAdminDto {
  @IsString()
  @Matches(/^[a-zA-Z0-9._-]{3,32}$/, {
    message: 'نام کاربری فقط حروف و اعداد انگلیسی',
  })
  username!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @MinLength(8)
  password!: string;

  @IsOptional()
  @IsIn(MANAGEABLE_ADMIN_ROLES)
  role?: (typeof MANAGEABLE_ADMIN_ROLES)[number];

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(ADMIN_PERMISSIONS.length)
  @IsIn(ADMIN_PERMISSIONS, { each: true })
  permissions?: AdminPermission[];
}

export class UpdateAdminDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsIn(MANAGEABLE_ADMIN_ROLES)
  role?: (typeof MANAGEABLE_ADMIN_ROLES)[number];

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(ADMIN_PERMISSIONS.length)
  @IsIn(ADMIN_PERMISSIONS, { each: true })
  permissions?: AdminPermission[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class SetPasswordDto {
  @IsString()
  @MinLength(8)
  password!: string;
}

/** پارامترهای مشترک فهرست‌ها */
export class ListQueryDto {
  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;

  /** 'true' | 'false' — فیلتر وضعیت فعال */
  @IsOptional()
  @IsIn(['true', 'false'])
  active?: string;

  @IsOptional()
  @IsString()
  companyId?: string;

  @IsOptional()
  @IsString()
  city?: string;
}

export class CreateCompanyDto {
  @IsOptional()
  @IsString()
  @Matches(
    /^(https:\/\/[^\s]+|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+|)$/,
    { message: 'لوگو باید PNG، JPEG، WebP یا لینک HTTPS باشد' },
  )
  @MaxLength(101000)
  logoUrl?: string;

  @IsString()
  @IsNotEmpty()
  name!: string;
}

export class UpdateCompanyDto {
  @IsOptional()
  @IsString()
  @Matches(
    /^(https:\/\/[^\s]+|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+|)$/,
    { message: 'لوگو باید PNG، JPEG، WebP یا لینک HTTPS باشد' },
  )
  @MaxLength(101000)
  logoUrl?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class PaymentQueryDto extends ListQueryDto {
  @IsOptional()
  @IsString()
  storeId?: string;

  @IsOptional()
  @IsString()
  employeeId?: string;

  /** فقط پرداخت‌هایی که بخشی از آن از این کیف پول کسر شده */
  @IsOptional()
  @IsString()
  walletDefinitionId?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsIn(['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED'])
  settlementStatus?: string;
}

export class BookingQueryDto extends ListQueryDto {
  @IsOptional()
  @IsIn(['CONFIRMED', 'PENDING', 'REJECTED', 'CANCELED'])
  status?: string;
}

export class FlightBookingQueryDto extends ListQueryDto {
  @IsOptional()
  @IsIn(['PROCESSING', 'CONFIRMED', 'REJECTED', 'REVIEW'])
  status?: string;
}

export class CreateEmployeeDto {
  @IsString()
  @Matches(/^\d{10}$/, { message: 'کد ملی باید ۱۰ رقم باشد' })
  nationalCode!: string;

  @IsOptional()
  @IsString()
  personnelCode?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  birthDate?: string;

  @IsString()
  @IsNotEmpty()
  firstName!: string;

  @IsString()
  @IsNotEmpty()
  lastName!: string;

  @IsString()
  @IsNotEmpty()
  companyId!: string;

  @IsIn(ORGANIZATIONAL_RANKS)
  organizationalRank!: (typeof ORGANIZATIONAL_RANKS)[number];

  @IsString()
  @Matches(/^09\d{9}$/, {
    message: 'شماره موبایل باید با ۰۹ شروع شود و ۱۱ رقم باشد',
  })
  phone!: string;
}

export class ImportEmployeeEntryDto {
  @Type(() => Number)
  @IsInt()
  @Min(2)
  rowNumber!: number;

  @IsString()
  @Matches(/^\d{10}$/)
  nationalCode!: string;

  @IsOptional()
  @IsString()
  personnelCode?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  birthDate?: string;

  @IsString()
  @IsNotEmpty()
  firstName!: string;

  @IsString()
  @IsNotEmpty()
  lastName!: string;

  @IsString()
  @Matches(/^09\d{9}$/)
  phone!: string;

  @IsIn(ORGANIZATIONAL_RANKS)
  organizationalRank!: (typeof ORGANIZATIONAL_RANKS)[number];
}

export class ImportEmployeesDto {
  @IsString()
  @IsNotEmpty()
  companyId!: string;

  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ImportEmployeeEntryDto)
  entries!: ImportEmployeeEntryDto[];
}

export class UpdateEmployeeDto {
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  birthDate?: string | null;

  @IsOptional()
  @IsString()
  @Matches(/^\d{10}$/)
  nationalCode?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  personnelCode?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  firstName?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  lastName?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  companyId?: string;

  @IsOptional()
  @IsIn(ORGANIZATIONAL_RANKS)
  organizationalRank?: (typeof ORGANIZATIONAL_RANKS)[number];

  @IsOptional()
  @IsString()
  @Matches(/^09\d{9}$/)
  phone?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateStoreDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Z0-9]{4,12}$/, { message: 'کد فروشگاه: حروف بزرگ و رقم' })
  code?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsString()
  @IsNotEmpty()
  phone!: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsString()
  @IsNotEmpty()
  address!: string;

  @IsOptional()
  @IsString()
  logoUrl?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @IsString()
  @Matches(/^IR\d{24}$/, { message: 'شماره شبا باید با IR و ۲۴ رقم وارد شود' })
  settlementIban!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  settlementOwnerName?: string;

  @IsString()
  @Matches(/^[a-zA-Z0-9._-]{3,32}$/)
  username!: string;

  @IsString()
  @MinLength(8)
  password!: string;
}

export class UpdateStoreDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Z0-9]{4,12}$/)
  code?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  logoUrl?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @IsOptional()
  @IsString()
  @Matches(/^IR\d{24}$/, { message: 'شماره شبا باید با IR و ۲۴ رقم وارد شود' })
  settlementIban?: string;

  @IsOptional()
  @IsString()
  settlementOwnerName?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[a-zA-Z0-9._-]{3,32}$/)
  username?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateWalletDefinitionDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @IsNotEmpty()
  companyId!: string;

  @IsIn(WALLET_KINDS)
  kind!: (typeof WALLET_KINDS)[number];

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  icon?: string;

  @IsOptional()
  @IsString()
  @Matches(
    /^(https:\/\/[^\s]+|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+|)$/,
    { message: 'تصویر کارت باید PNG، JPEG، WebP یا لینک HTTPS باشد' },
  )
  @MaxLength(101000)
  imageUrl?: string;

  /** `null` صریح = نامحدود؛ `@IsOptional` هم undefined و هم null را رد می‌کند */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  defaultCap?: number | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  storeIds?: string[];
}

export class DeleteWalletDefinitionDto {
  /** یادداشت حسابرسی: چرا کیف پول حذف شد */
  @IsString()
  @MinLength(3, { message: 'دلیل حذف را بنویسید' })
  note!: string;
}

export class UpdateWalletDefinitionDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  companyId?: string;

  @IsOptional()
  @IsIn(WALLET_KINDS)
  kind?: (typeof WALLET_KINDS)[number];

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  icon?: string;

  @IsOptional()
  @IsString()
  @Matches(
    /^(https:\/\/[^\s]+|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+|)$/,
    { message: 'تصویر کارت باید PNG، JPEG، WebP یا لینک HTTPS باشد' },
  )
  @MaxLength(101000)
  imageUrl?: string;

  /** `null` صریح = نامحدود؛ `@IsOptional` هم undefined و هم null را رد می‌کند */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  defaultCap?: number | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  storeIds?: string[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateAllocationDto {
  @IsString()
  @IsNotEmpty()
  definitionId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  cap!: number;

  @IsDateString()
  expiresAt!: string;
}

export class UpdateAllocationDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  cap?: number;

  @IsOptional()
  @IsDateString()
  expiresAt?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/** یک سطر از فایل تخصیص: کارمند با مبلغ شارژ و انقضای مخصوص خودش */
export class BulkAllocateEntryDto {
  @IsString()
  @IsNotEmpty()
  nationalCode!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  cap!: number;

  @IsDateString()
  expiresAt!: string;
}

export class BulkAllocateDto {
  @IsString()
  @IsNotEmpty()
  definitionId!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  employeeIds?: string[];

  /**
   * سطرهای آمده از فایل. اگر پر باشد، `cap`/`expiresAt`/`employeeIds` نادیده
   * گرفته می‌شوند و تخصیص فقط به همین کارمندان با مقادیر خودشان انجام می‌شود.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BulkAllocateEntryDto)
  entries?: BulkAllocateEntryDto[];

  /** سقف یکسان برای همه — وقتی `entries` نیامده باشد اجباری است */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  cap?: number;

  /** انقضای یکسان برای همه — وقتی `entries` نیامده باشد اجباری است */
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

export class AdjustAllocationDto {
  /** مبلغ مثبت = افزایش مانده (برگشت)، منفی = کسر دستی */
  @Type(() => Number)
  @IsInt()
  amount!: number;

  @IsString()
  @IsNotEmpty()
  note!: string;
}

export class TopUpAllocationDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  amount!: number;
}

export class TourismSplitQueryDto {
  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsIn(['HOTEL', 'FLIGHT'])
  kind?: 'HOTEL' | 'FLIGHT';

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}
