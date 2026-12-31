import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  HotelProviderName,
  HotelProviderSettings,
  isHotelProviderName,
} from '@sanpay/models';
import { HotelProviderSetting } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ProviderKey } from './providers/provider-id';

/**
 * Hotel provider routing settings.
 *
 * Stored in the database (HotelProviderSetting table, single row with fixed
 * id "default") and served through a short-lived in-memory cache; every admin
 * save invalidates the cache so the change applies immediately. If no row
 * exists yet, the service falls back to the env flags
 * (HOTELYAR_ENABLED / EGHAMAT24_CITIES) to preserve the previous behavior.
 */

export type { HotelProviderSettings };

export type UpdateHotelProvidersInput = {
  hotelyarEnabled?: boolean;
  eghamat24Enabled?: boolean;
  defaultProvider?: HotelProviderName;
  cityProviders?: Record<string, HotelProviderName>;
};

const SETTING_ID = 'default';
// Short cache; TTL only picks up changes made by another process. Every save invalidates it.
const CACHE_TTL_MS = 30_000;
const MAX_CITY_OVERRIDES = 500;
const MAX_CITY_KEY_LENGTH = 120;

/** Normalize a city name for matching: Arabic yeh/kaf -> Persian, zwnj/extra spaces. */
export function normalizeCityName(name: string): string {
  return (name ?? '')
    .replace(/[\u064a\u0649]/g, 'ی') // arabic yeh / alef maksura -> Persian yeh
    .replace(/\u0643/g, 'ک') // arabic kaf -> Persian kaf
    .replace(/\u200c/g, ' ') // zwnj -> space
    .replace(/\s+/g, ' ')
    .trim();
}

/** Env-based fallback — the previous behavior of the HOTELYAR_ENABLED flag. */
export function envFallbackSettings(): HotelProviderSettings {
  const hotelyarEnabled =
    process.env.HOTELYAR_ENABLED?.trim().toLowerCase() === 'true';
  const configured = (process.env.EGHAMAT24_CITIES ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const egCities = configured.length > 0 ? configured : ['مشهد'];
  const cityProviders: Record<string, HotelProviderName> = {};
  // When hotelyar is disabled every city is served by eghamat24, so no overrides are needed.
  if (hotelyarEnabled) {
    for (const city of egCities) {
      cityProviders[normalizeCityName(city)] = 'EGHAMAT24';
    }
  }
  return {
    hotelyarEnabled,
    eghamat24Enabled: true,
    defaultProvider: hotelyarEnabled ? 'HOTELYAR' : 'EGHAMAT24',
    cityProviders,
  };
}

/** Internal ProviderKey (`hy`/`eg`) for a display name. */
export function providerKeyOf(name: HotelProviderName): ProviderKey {
  return name === 'HOTELYAR' ? 'hy' : 'eg';
}

/**
 * Provider that serves a city given the settings: city override first, then
 * defaultProvider. If the chosen provider is disabled, fall back to the other
 * (enabled) one so no request ever goes to a disabled provider.
 */
export function resolveProviderKey(
  settings: HotelProviderSettings,
  cityName: string,
  cityId?: string,
): ProviderKey {
  let chosen: ProviderKey =
    settings.defaultProvider === 'HOTELYAR' ? 'hy' : 'eg';
  const normalized = normalizeCityName(cityName ?? '');
  for (const [key, name] of Object.entries(settings.cityProviders ?? {})) {
    if (!isHotelProviderName(name)) continue;
    const wanted = normalizeCityName(key);
    const matches =
      (cityId !== undefined && cityId === key) ||
      (normalized.length > 0 &&
        wanted.length > 0 &&
        (normalized.includes(wanted) || wanted.includes(normalized)));
    if (matches) {
      chosen = providerKeyOf(name);
      break;
    }
  }
  const enabled = (key: ProviderKey) =>
    key === 'hy' ? settings.hotelyarEnabled : settings.eghamat24Enabled;
  if (!enabled(chosen)) {
    chosen = chosen === 'hy' ? 'eg' : 'hy';
  }
  return chosen;
}

function fromRow(row: HotelProviderSetting): HotelProviderSettings {
  const cityProviders: Record<string, HotelProviderName> = {};
  const raw = (row.cityProviders ?? {}) as Record<string, unknown>;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (isHotelProviderName(value)) cityProviders[key] = value;
    }
  }
  return {
    hotelyarEnabled: row.hotelyarEnabled,
    eghamat24Enabled: row.eghamat24Enabled,
    defaultProvider: row.defaultProvider,
    cityProviders,
  };
}

function validateCityProviders(
  value: unknown,
): Record<string, HotelProviderName> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequestException('cityProviders باید یک شیء باشد');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_CITY_OVERRIDES) {
    throw new BadRequestException(
      `حداکثر ${MAX_CITY_OVERRIDES} شهر می‌تواند تنظیم اختصاصی داشته باشد`,
    );
  }
  const result: Record<string, HotelProviderName> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    if (!key || key.length > MAX_CITY_KEY_LENGTH) {
      throw new BadRequestException('نام شهرِ تنظیم اختصاصی نامعتبر است');
    }
    if (!isHotelProviderName(rawValue)) {
      throw new BadRequestException(
        `مقدار تأمین‌کننده برای شهر «${key}» باید HOTELYAR یا EGHAMAT24 باشد`,
      );
    }
    result[key] = rawValue;
  }
  return result;
}

@Injectable()
export class HotelProviderSettingsService {
  private readonly logger = new Logger(HotelProviderSettingsService.name);
  private cache: { at: number; value: HotelProviderSettings } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Read settings — short cache, invalidated on every save. */
  async resolve(): Promise<HotelProviderSettings> {
    if (this.cache && Date.now() - this.cache.at < CACHE_TTL_MS) {
      return this.cache.value;
    }
    const row = await this.prisma.hotelProviderSetting.findUnique({
      where: { id: SETTING_ID },
    });
    const value = row ? fromRow(row) : envFallbackSettings();
    this.cache = { at: Date.now(), value };
    return value;
  }

  /** Invalidate the cache — called after every save so the change applies at once. */
  invalidate(): void {
    this.cache = null;
  }

  /**
   * Save settings with validation:
   * - both providers can never be disabled at once (400 with a Persian message)
   * - if one is disabled, defaultProvider automatically moves to the enabled one
   * - cityProviders is validated
   * AdminAuditLog is written by the database trigger (capture_admin_write)
   * while the AdminAuditInterceptor scope of the PUT/PATCH request is active.
   */
  async save(
    input: UpdateHotelProvidersInput,
  ): Promise<HotelProviderSettings> {
    if (
      (input.hotelyarEnabled !== undefined &&
        typeof input.hotelyarEnabled !== 'boolean') ||
      (input.eghamat24Enabled !== undefined &&
        typeof input.eghamat24Enabled !== 'boolean')
    ) {
      throw new BadRequestException(
        'مقدار فلگ تأمین‌کننده باید true یا false باشد',
      );
    }
    if (
      input.defaultProvider !== undefined &&
      !isHotelProviderName(input.defaultProvider)
    ) {
      throw new BadRequestException(
        'تأمین‌کنندهٔ پیش‌فرض باید HOTELYAR یا EGHAMAT24 باشد',
      );
    }

    const current = await this.resolve();
    const hotelyarEnabled = input.hotelyarEnabled ?? current.hotelyarEnabled;
    const eghamat24Enabled =
      input.eghamat24Enabled ?? current.eghamat24Enabled;
    if (!hotelyarEnabled && !eghamat24Enabled) {
      throw new BadRequestException(
        'حداقل یکی از تأمین‌کنندگان هتل باید فعال بماند؛ نمی‌توانید هر دو را خاموش کنید',
      );
    }

    let defaultProvider = input.defaultProvider ?? current.defaultProvider;
    if (defaultProvider === 'HOTELYAR' && !hotelyarEnabled) {
      defaultProvider = 'EGHAMAT24';
    } else if (defaultProvider === 'EGHAMAT24' && !eghamat24Enabled) {
      defaultProvider = 'HOTELYAR';
    }

    const cityProviders =
      input.cityProviders !== undefined
        ? validateCityProviders(input.cityProviders)
        : current.cityProviders;

    const data = {
      hotelyarEnabled,
      eghamat24Enabled,
      defaultProvider,
      cityProviders,
    };
    const row = await this.prisma.hotelProviderSetting.upsert({
      where: { id: SETTING_ID },
      create: { id: SETTING_ID, ...data },
      update: data,
    });
    const value = fromRow(row);
    this.cache = { at: Date.now(), value };
    this.logger.log(
      `hotel provider settings updated: hotelyar=${value.hotelyarEnabled} eghamat24=${value.eghamat24Enabled} default=${value.defaultProvider} cityOverrides=${Object.keys(value.cityProviders).length}`,
    );
    return value;
  }
}
