/**
 * Types for the admin-controlled hotel provider routing settings.
 *
 * Type-only (erased at compile time): the display names of the providers must
 * appear ONLY in the admin dashboard (`apps/dashboard`), never in the employee
 * app, so no label constants live here.
 */

/** Provider name as stored in the settings table — not the internal id prefix. */
export type HotelProviderName = 'HOTELYAR' | 'EGHAMAT24';

export const HOTEL_PROVIDER_NAMES: readonly HotelProviderName[] = [
  'HOTELYAR',
  'EGHAMAT24',
];

export function isHotelProviderName(
  value: unknown,
): value is HotelProviderName {
  return (
    typeof value === 'string' &&
    (HOTEL_PROVIDER_NAMES as readonly string[]).includes(value)
  );
}

/** Resolved routing settings — exactly one row in `HotelProviderSetting`. */
export interface HotelProviderSettings {
  hotelyarEnabled: boolean;
  eghamat24Enabled: boolean;
  defaultProvider: HotelProviderName;
  /** city id/name → provider override; empty means "use defaultProvider" */
  cityProviders: Record<string, HotelProviderName>;
}

/** One selectable city for the admin UI, with its currently assigned provider. */
export interface HotelProviderCityOption {
  id: string;
  name: string;
  provider: HotelProviderName;
}

/** GET /api/admin/tourism/hotel-providers */
export interface HotelProvidersResponse {
  settings: HotelProviderSettings;
  cities: HotelProviderCityOption[];
}

/** PUT/PATCH /api/admin/tourism/hotel-providers — all fields optional */
export interface UpdateHotelProvidersInput {
  hotelyarEnabled?: boolean;
  eghamat24Enabled?: boolean;
  defaultProvider?: HotelProviderName;
  cityProviders?: Record<string, HotelProviderName>;
}
