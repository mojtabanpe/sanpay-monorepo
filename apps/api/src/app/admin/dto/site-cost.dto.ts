import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const SITE_COST_PERIODS = ['WARRANTY', 'SUPPORT'] as const;
const SITE_COST_STATUSES = ['UNPAID', 'PAID'] as const;

/** فیلتر فهرست هزینه‌های سایت — هر دو فیلد اختیاری */
export class SiteCostQueryDto {
  @IsOptional()
  @IsIn(SITE_COST_PERIODS)
  period?: 'WARRANTY' | 'SUPPORT';

  @IsOptional()
  @IsIn(SITE_COST_STATUSES)
  status?: 'UNPAID' | 'PAID';
}

export class CreateSiteCostDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsIn(SITE_COST_PERIODS)
  period?: 'WARRANTY' | 'SUPPORT';

  /** ریال — عدد صحیح غیرمنفی */
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  amount!: number;

  /** تاریخ انجام کار — YYYY-MM-DD */
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  workDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateSiteCostDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsIn(SITE_COST_PERIODS)
  period?: 'WARRANTY' | 'SUPPORT';

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  amount?: number;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  workDate?: string;

  @IsOptional()
  @IsIn(SITE_COST_STATUSES)
  status?: 'UNPAID' | 'PAID';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}
