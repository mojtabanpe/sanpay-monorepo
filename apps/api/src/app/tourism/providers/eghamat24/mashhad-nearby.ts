import { NearPlace } from '@sanpay/models';

export interface GeoPoint {
  lat: number;
  lng: number;
}

interface Landmark extends GeoPoint {
  title: string;
}

/**
 * مرکز تقریبی مشهد و حداکثر شعاع مجاز (کیلومتر) برای اعتبارسنجی مختصات هتل؛
 * از نمایش فاصله‌های نامعتبر برای مختصات اشتباه یا خارج از مشهد جلوگیری می‌کند.
 */
const MASHHAD_CENTER: GeoPoint = { lat: 36.2972, lng: 59.6067 };
const MAX_MASHHAD_RADIUS_KM = 60;

/** ضریب تبدیل فاصلهٔ مستقیم (Haversine) به مسیر شهری تقریبی */
const URBAN_ROUTE_FACTOR = 1.25;
/** سرعت متوسط پیاده‌روی (km/h) برای فاصله‌های زیر ۱ کیلومتر */
const WALKING_SPEED_KMH = 4.5;
/** سرعت متوسط خودرو در بافت شهری مشهد (km/h) */
const DRIVING_SPEED_KMH = 30;

/** نقاط شاخص معتبر مشهد برای محاسبهٔ مکان‌های نزدیک هتل‌های اقامت۲۴ (GRS) */
export const MASHHAD_LANDMARKS: readonly Landmark[] = [
  { title: 'حرم مطهر امام رضا (ع)', lat: 36.288, lng: 59.6157 },
  { title: 'بازار رضا', lat: 36.2816, lng: 59.6184 },
  { title: 'موزه نادری (آرامگاه نادرشاه)', lat: 36.2952, lng: 59.6069 },
  { title: 'ایستگاه راه‌آهن مشهد', lat: 36.3106, lng: 59.6156 },
  { title: 'پایانه مسافربری امام رضا (ع)', lat: 36.2458, lng: 59.6027 },
  {
    title: 'فرودگاه بین‌المللی شهید هاشمی‌نژاد مشهد',
    lat: 36.2352,
    lng: 59.641,
  },
  { title: 'پارک کوهسنگی', lat: 36.2804, lng: 59.5665 },
  { title: 'پارک ملت مشهد', lat: 36.3204, lng: 59.5403 },
  { title: 'مجتمع تجاری الماس شرق', lat: 36.3578, lng: 59.6317 },
  { title: 'سرزمین موج‌های آبی', lat: 36.3646, lng: 59.4979 },
  { title: 'آرامگاه فردوسی (طوس)', lat: 36.486, lng: 59.5174 },
];

const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

function toFaDigits(value: string): string {
  return value.replace(
    /\d/g,
    (digit) => PERSIAN_DIGITS[Number(digit)] ?? digit,
  );
}

function normalizeCity(name: string): string {
  return (name ?? '')
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/‌/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isMashhadCity(cityName: string): boolean {
  return normalizeCity(cityName).includes('مشهد');
}

/**
 * پیش‌فرض `false` است تا روی پروداکشن (`master`) هیچ تغییر رفتاری ایجاد نشود.
 * فقط در صورت تنظیم صریح `TOURISM_MASHHAD_GEO_NEARBY_ENABLED=true` (روی staging) فعال می‌شود.
 */
export function isMashhadGeoNearbyEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env['TOURISM_MASHHAD_GEO_NEARBY_ENABLED']?.trim().toLowerCase() === 'true'
  );
}

/** فاصلهٔ مستقیم دو نقطه روی کرهٔ زمین بر حسب کیلومتر (فرمول Haversine) */
export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * earthRadiusKm * Math.asin(Math.min(1, Math.sqrt(h)));
}

function isValidGeo(geo: GeoPoint | null | undefined): geo is GeoPoint {
  if (!geo) return false;
  const { lat, lng } = geo;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat === 0 && lng === 0) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  return true;
}

/** قالب‌بندی فاصله سازگار با نمایش مکان‌های نزدیک در UI هتل‌یار */
export function formatMashhadDistance(straightKm: number): string {
  const routeKm = straightKm * URBAN_ROUTE_FACTOR;
  if (routeKm < 1) {
    const meters = Math.max(50, Math.round((routeKm * 1000) / 50) * 50);
    const minutes = Math.max(1, Math.round((routeKm / WALKING_SPEED_KMH) * 60));
    return `حدود ${toFaDigits(String(minutes))} دقیقه پیاده (${toFaDigits(String(meters))} متر)`;
  }
  const roundedKm = Math.round(routeKm * 10) / 10;
  const kmText = Number.isInteger(roundedKm)
    ? String(roundedKm)
    : roundedKm.toFixed(1);
  const minutes = Math.max(2, Math.round((routeKm / DRIVING_SPEED_KMH) * 60));
  return `حدود ${toFaDigits(String(minutes))} دقیقه با ماشین (${toFaDigits(kmText)} کیلومتر)`;
}

/**
 * محاسبهٔ مکان‌های نزدیک برای هتل‌های مشهد از روی مختصات `geo`.
 * اگر feature flag خاموش باشد، شهر مشهد نباشد، یا مختصات نامعتبر/خارج از مشهد باشد `[]` برمی‌گرداند.
 */
export function computeMashhadNearPlaces(
  geo: GeoPoint | null | undefined,
  cityName: string,
  env: NodeJS.ProcessEnv = process.env,
): NearPlace[] {
  if (!isMashhadGeoNearbyEnabled(env)) return [];
  if (!isMashhadCity(cityName)) return [];
  if (!isValidGeo(geo)) return [];
  if (haversineKm(geo, MASHHAD_CENTER) > MAX_MASHHAD_RADIUS_KM) return [];

  return MASHHAD_LANDMARKS.map((landmark) => ({
    title: landmark.title,
    km: haversineKm(geo, landmark),
  }))
    .sort((a, b) => a.km - b.km)
    .map(({ title, km }) => ({
      title,
      distance: formatMashhadDistance(km),
    }));
}
