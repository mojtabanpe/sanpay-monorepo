import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { TourismCity } from '@sanpay/models';
import {
  HotelProviderSettings,
  HotelProviderSettingsService,
  resolveProviderKey,
} from '../hotel-provider-settings.service';
import { Eghamat24Provider } from './eghamat24/eghamat24.provider';
import { HotelProvider } from './hotel-provider';
import { HotelyarProvider } from './hotelyar/hotelyar.provider';
import { PROVIDER_NAMES, ProviderKey, providerOf } from './provider-id';

/**
 * Routing between the two hotel providers.
 *
 * The business rule is no longer hard-coded: which provider is enabled, which
 * one is the default, and which city goes to which provider all come from the
 * admin-controlled settings (database + short cache), resolved once per call.
 * A disabled provider never receives a single API call on the catalog/search
 * paths; its previous bookings still render from the database.
 *
 * Everything downstream stays automatic: every id we hand to the client carries
 * its provider, so hotel details, search and booking all go to the same
 * provider without re-deciding the city.
 */
@Injectable()
export class HotelProviderRouter {
  private readonly logger = new Logger(HotelProviderRouter.name);

  private readonly providers: Record<ProviderKey, HotelProvider>;

  constructor(
    private readonly hotelyar: HotelyarProvider,
    private readonly eghamat24: Eghamat24Provider,
    private readonly settings: HotelProviderSettingsService,
  ) {
    this.providers = { hy: hotelyar, eg: eghamat24 };
  }

  private isEnabled(key: ProviderKey, settings: HotelProviderSettings): boolean {
    return key === 'hy'
      ? settings.hotelyarEnabled
      : settings.eghamat24Enabled;
  }

  /** All enabled providers — for operations that must run on each of them */
  async all(): Promise<HotelProvider[]> {
    const settings = await this.settings.resolve();
    return (['hy', 'eg'] as ProviderKey[])
      .filter((key) => this.isEnabled(key, settings))
      .map((key) => this.providers[key]);
  }

  byKey(key: ProviderKey): HotelProvider {
    return this.providers[key];
  }

  /**
   * Provider owning an id — only for catalog/search paths. When the provider is
   * disabled, a `hy:*` id gets 404 so no call ever reaches its API; previous
   * bookings are served from the database only.
   */
  async forId(id: string): Promise<HotelProvider> {
    const key = providerOf(id);
    const settings = await this.settings.resolve();
    if (!this.isEnabled(key, settings)) {
      throw new NotFoundException('مورد درخواستی در دسترس نیست');
    }
    return this.providers[key];
  }

  /**
   * City → provider assignment. Settings are resolved once and the returned
   * function is synchronous, so list filters can use it without extra awaits.
   */
  async cityAssigner(): Promise<
    (cityName: string, cityId?: string) => ProviderKey
  > {
    const settings = await this.settings.resolve();
    return (cityName, cityId) => resolveProviderKey(settings, cityName, cityId);
  }

  /** Which provider serves this city right now. */
  async providerForCity(cityName: string, cityId?: string): Promise<ProviderKey> {
    const settings = await this.settings.resolve();
    return resolveProviderKey(settings, cityName, cityId);
  }

  /**
   * City list of the enabled providers, with the routing rule applied.
   *
   * A disabled provider is never called (zero API calls); if one of the two
   * services fails, the other cities still come back — one provider being down
   * must not take down the whole tourism tab. Errors are logged, not silent.
   */
  async cities(): Promise<TourismCity[]> {
    const settings = await this.settings.resolve();
    const [hotelyarCities, eghamat24Cities] = await Promise.all([
      settings.hotelyarEnabled
        ? this.safeCities(this.hotelyar)
        : Promise.resolve([]),
      settings.eghamat24Enabled
        ? this.safeCities(this.eghamat24)
        : Promise.resolve([]),
    ]);

    return [
      // each city appears only from the provider it is assigned to — no duplicates
      ...hotelyarCities.filter(
        (city) => resolveProviderKey(settings, city.name, city.id) === 'hy',
      ),
      ...eghamat24Cities.filter(
        (city) => resolveProviderKey(settings, city.name, city.id) === 'eg',
      ),
    ].sort((a, b) => a.name.localeCompare(b.name, 'fa'));
  }

  /**
   * All selectable cities of the enabled providers with their current assignment
   * — used by the admin panel UI. Disabled providers are not called.
   */
  async cityOptions(): Promise<
    { id: string; name: string; provider: 'HOTELYAR' | 'EGHAMAT24' }[]
  > {
    const settings = await this.settings.resolve();
    const [hotelyarCities, eghamat24Cities] = await Promise.all([
      settings.hotelyarEnabled
        ? this.safeCities(this.hotelyar)
        : Promise.resolve([]),
      settings.eghamat24Enabled
        ? this.safeCities(this.eghamat24)
        : Promise.resolve([]),
    ]);
    const options = [
      ...hotelyarCities.map((city) => ({
        id: city.id,
        name: city.name,
        key: resolveProviderKey(settings, city.name, city.id),
      })),
      ...eghamat24Cities.map((city) => ({
        id: city.id,
        name: city.name,
        key: resolveProviderKey(settings, city.name, city.id),
      })),
    ];
    return options
      .map((option) => ({
        id: option.id,
        name: option.name,
        provider: option.key === 'hy' ? ('HOTELYAR' as const) : ('EGHAMAT24' as const),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'fa'));
  }

  private async safeCities(provider: HotelProvider): Promise<TourismCity[]> {
    try {
      return await provider.cities();
    } catch (error) {
      this.logger.error(
        `دریافت فهرست شهرهای ${PROVIDER_NAMES[provider.key]} ناموفق بود`,
        error instanceof Error ? error.stack : String(error),
      );
      return [];
    }
  }
}
