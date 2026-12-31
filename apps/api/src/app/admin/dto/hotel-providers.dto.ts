import { IsBoolean, IsIn, IsObject, IsOptional } from 'class-validator';

const PROVIDER_NAMES = ['HOTELYAR', 'EGHAMAT24'] as const;

/**
 * Editing hotel provider routing settings.
 * Business rules (both providers off, default on a disabled provider, invalid
 * city overrides) are enforced in HotelProviderSettingsService.save().
 */
export class UpdateHotelProvidersDto {
  @IsOptional()
  @IsBoolean()
  hotelyarEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  eghamat24Enabled?: boolean;

  @IsOptional()
  @IsIn(PROVIDER_NAMES)
  defaultProvider?: 'HOTELYAR' | 'EGHAMAT24';

  @IsOptional()
  @IsObject()
  cityProviders?: Record<string, 'HOTELYAR' | 'EGHAMAT24'>;
}
