import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toHotelDetail } from '../src/app/tourism/providers/eghamat24/eghamat24.mapper';
import { GrsPropertyDetails } from '../src/app/tourism/providers/eghamat24/grs.types';
import {
  MASHHAD_LANDMARKS,
  computeMashhadNearPlaces,
  formatMashhadDistance,
  haversineKm,
  isMashhadGeoNearbyEnabled,
} from '../src/app/tourism/providers/eghamat24/mashhad-nearby';

function sampleMashhadProperty(
  overrides: Partial<GrsPropertyDetails> = {},
): GrsPropertyDetails {
  return {
    id: 101,
    name: 'هتل درویشی مشهد',
    type: 'hotel',
    star: 5,
    city_id: 37,
    address: 'خیابان امام رضا، بین امام رضا ۲۴ و ۲۶',
    latitude: 36.2785,
    longitude: 59.6195,
    description: 'هتل پنج‌ستاره در مشهد',
    images: [],
    facilities: [],
    ...overrides,
  } as GrsPropertyDetails;
}

const mashhadCities = new Map<number, string>([[37, 'مشهد مقدس']]);

test('feature flag defaults to false so production stays unchanged', () => {
  assert.equal(isMashhadGeoNearbyEnabled({}), false);
  assert.equal(
    isMashhadGeoNearbyEnabled({ TOURISM_MASHHAD_GEO_NEARBY_ENABLED: '' }),
    false,
  );
  assert.equal(
    isMashhadGeoNearbyEnabled({ TOURISM_MASHHAD_GEO_NEARBY_ENABLED: 'false' }),
    false,
  );
  assert.equal(
    isMashhadGeoNearbyEnabled({ TOURISM_MASHHAD_GEO_NEARBY_ENABLED: '1' }),
    false,
  );
  assert.equal(
    isMashhadGeoNearbyEnabled({ TOURISM_MASHHAD_GEO_NEARBY_ENABLED: 'true' }),
    true,
  );
  assert.equal(
    isMashhadGeoNearbyEnabled({ TOURISM_MASHHAD_GEO_NEARBY_ENABLED: ' TRUE ' }),
    true,
  );
});

test('computeMashhadNearPlaces returns [] when feature flag is off', () => {
  const places = computeMashhadNearPlaces(
    { lat: 36.287, lng: 59.616 },
    'مشهد',
    {},
  );
  assert.deepEqual(places, []);
});

test('computeMashhadNearPlaces computes sorted landmarks near Haram when flag is true', () => {
  const places = computeMashhadNearPlaces(
    { lat: 36.2872, lng: 59.6159 },
    'مشهد مقدس',
    { TOURISM_MASHHAD_GEO_NEARBY_ENABLED: 'true' },
  );

  assert.equal(places.length, MASHHAD_LANDMARKS.length);
  assert.equal(places[0].title, 'حرم مطهر امام رضا (ع)');
  assert.match(places[0].distance, /پیاده/);
  assert.match(places[0].distance, /متر/);
  // دورترین نقطه (آرامگاه فردوسی) باید در انتهای لیست با فاصلهٔ خودرویی باشد
  assert.equal(places[places.length - 1].title, 'آرامگاه فردوسی (طوس)');
  assert.match(places[places.length - 1].distance, /با ماشین/);
  assert.match(places[places.length - 1].distance, /کیلومتر/);
});

test('handles missing, zero, invalid, or out-of-Mashhad geo coordinates safely', () => {
  const env = { TOURISM_MASHHAD_GEO_NEARBY_ENABLED: 'true' };

  assert.deepEqual(computeMashhadNearPlaces(null, 'مشهد', env), []);
  assert.deepEqual(computeMashhadNearPlaces(undefined, 'مشهد', env), []);
  assert.deepEqual(
    computeMashhadNearPlaces({ lat: 0, lng: 0 }, 'مشهد', env),
    [],
  );
  assert.deepEqual(
    computeMashhadNearPlaces({ lat: Number.NaN, lng: 59.6 }, 'مشهد', env),
    [],
  );
  assert.deepEqual(
    computeMashhadNearPlaces({ lat: 95, lng: 59.6 }, 'مشهد', env),
    [],
  );
  // مختصات تهران — خارج از شعاع مجاز مشهد
  assert.deepEqual(
    computeMashhadNearPlaces({ lat: 35.6892, lng: 51.389 }, 'مشهد', env),
    [],
  );
});

test('returns [] for non-Mashhad cities even when flag is enabled', () => {
  const places = computeMashhadNearPlaces(
    { lat: 36.2872, lng: 59.6159 },
    'تهران',
    { TOURISM_MASHHAD_GEO_NEARBY_ENABLED: 'true' },
  );
  assert.deepEqual(places, []);
});

test('haversineKm and formatMashhadDistance produce sensible values', () => {
  // فاصلهٔ حرم تا فرودگاه مشهد حدود ۶.۳ کیلومتر مستقیم است
  const km = haversineKm(
    { lat: 36.288, lng: 59.6157 },
    { lat: 36.2352, lng: 59.641 },
  );
  assert.ok(km > 5.5 && km < 7.0, `expected ~6.3km, got ${km}`);

  const walk = formatMashhadDistance(0.35);
  assert.match(walk, /^حدود [۰-۹]+ دقیقه پیاده \([۰-۹]+ متر\)$/);

  const drive = formatMashhadDistance(6.3);
  assert.match(drive, /^حدود [۰-۹]+ دقیقه با ماشین \([۰-۹.]+ کیلومتر\)$/);
});

test('toHotelDetail keeps nearPlaces empty when flag is off and populates when enabled', () => {
  const prev = process.env['TOURISM_MASHHAD_GEO_NEARBY_ENABLED'];
  try {
    delete process.env['TOURISM_MASHHAD_GEO_NEARBY_ENABLED'];
    const offDetail = toHotelDetail(sampleMashhadProperty(), mashhadCities);
    assert.deepEqual(offDetail.nearPlaces, []);
    assert.deepEqual(offDetail.geo, { lat: 36.2785, lng: 59.6195 });

    process.env['TOURISM_MASHHAD_GEO_NEARBY_ENABLED'] = 'true';
    const onDetail = toHotelDetail(sampleMashhadProperty(), mashhadCities);
    assert.equal(onDetail.nearPlaces.length, MASHHAD_LANDMARKS.length);
    assert.equal(onDetail.nearPlaces[0].title, 'بازار رضا');

    const noGeoDetail = toHotelDetail(
      sampleMashhadProperty({ latitude: null, longitude: null }),
      mashhadCities,
    );
    assert.equal(noGeoDetail.geo, null);
    assert.deepEqual(noGeoDetail.nearPlaces, []);
  } finally {
    if (prev === undefined)
      delete process.env['TOURISM_MASHHAD_GEO_NEARBY_ENABLED'];
    else process.env['TOURISM_MASHHAD_GEO_NEARBY_ENABLED'] = prev;
  }
});
