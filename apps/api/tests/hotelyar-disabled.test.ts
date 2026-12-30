import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotFoundException } from '@nestjs/common';
import {
  MIN_HOTEL_STARS,
  TourismCity,
  effectiveHotelMinRate,
} from '@sanpay/models';
import { HotelProviderRouter } from '../src/app/tourism/providers/hotel-provider.router';
import { HotelProvider } from '../src/app/tourism/providers/hotel-provider';
import { ProviderKey } from '../src/app/tourism/providers/provider-id';
import { HotelyarStatusSync } from '../src/app/tourism/hotelyar-status-sync.service';

/** Hutcherson_env را حفظ می‌کند و بعد از تست برمی‌گرداند */
async function withEnv(
  values: Record<string, string | undefined>,
  run: () => void | Promise<void>,
) {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(values)) {
    saved[key] = process.env[key];
    const value = values[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await run();
  } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

class FakeProvider extends HotelProvider {
  calls = 0;
  constructor(
    readonly key: ProviderKey,
    private readonly cityList: TourismCity[],
  ) {
    super();
  }
  async cities(): Promise<TourismCity[]> {
    this.calls++;
    return this.cityList;
  }
  async hotels(): Promise<never[]> {
    this.calls++;
    return [];
  }
  async hotel(): Promise<null> {
    this.calls++;
    return null;
  }
  async search(): Promise<never[]> {
    this.calls++;
    return [];
  }
  async reserve(): Promise<never> {
    throw new Error('not implemented');
  }
  async confirm(): Promise<never> {
    throw new Error('not implemented');
  }
  async cancel(): Promise<never> {
    throw new Error('not implemented');
  }
  async acceptCancel(): Promise<never> {
    throw new Error('not implemented');
  }
  async rejectCancel(): Promise<never> {
    throw new Error('not implemented');
  }
}

const city = (id: string, name: string): TourismCity => ({ id, name });

function makeRouter() {
  const hy = new FakeProvider('hy', [
    city('hy:1', 'تهران'),
    city('hy:2', 'مشهد'),
  ]);
  const eg = new FakeProvider('eg', [
    city('eg:3', 'مشهد مقدس'),
    city('eg:4', 'شیراز'),
  ]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { router: new HotelProviderRouter(hy as any, eg as any), hy, eg };
}

test('hotelyar disabled (default): zero hotelyar calls, all cities from eg', async () => {
  await withEnv(
    { HOTELYAR_ENABLED: undefined, EGHAMAT24_CITIES: undefined },
    async () => {
      const { router, hy, eg } = makeRouter();

      assert.deepEqual(router.all().map((p) => p.key), ['eg']);

      const cities = await router.cities();
      assert.equal(hy.calls, 0, 'hotelyar.cities must not be called');
      assert.deepEqual(
        cities.map((c) => c.id),
        ['eg:4', 'eg:3'],
      );

      assert.equal(router.servedByEghamat24('تهران'), true);
      assert.equal(router.servedByEghamat24('هر شهر دیگری'), true);

      assert.throws(() => router.forId('hy:12'), NotFoundException);
      assert.equal(router.forId('eg:3').key, 'eg');
      assert.equal(hy.calls, 0);
      assert.ok(eg.calls >= 0);
    },
  );
});

test('HOTELYAR_ENABLED=true restores the old split (reversible)', async () => {
  await withEnv(
    { HOTELYAR_ENABLED: 'true', EGHAMAT24_CITIES: undefined },
    async () => {
      const { router, hy } = makeRouter();

      assert.deepEqual(
        router.all().map((p) => p.key),
        ['hy', 'eg'],
      );

      const cities = await router.cities();
      // رفتار قدیمی: فقط مشهد از اقامت۲۴ (eg:3)، بقیهٔ شهرها از hy؛ مشهدِ hy فیلتر می‌شود
      assert.deepEqual(
        cities.map((c) => c.id).sort(),
        ['eg:3', 'hy:1'].sort(),
      );
      assert.equal(hy.calls, 1);

      assert.equal(router.servedByEghamat24('مشهد'), true);
      assert.equal(router.servedByEghamat24('تهران'), false);
      assert.equal(router.forId('hy:12').key, 'hy');
    },
  );
});

test('server-side star floor: never below MIN_HOTEL_STARS', () => {
  assert.equal(MIN_HOTEL_STARS, 3);
  assert.equal(effectiveHotelMinRate(0), 3);
  assert.equal(effectiveHotelMinRate(1), 3);
  assert.equal(effectiveHotelMinRate(2), 3);
  assert.equal(effectiveHotelMinRate(3), 3);
  assert.equal(effectiveHotelMinRate(5), 5);
});

test('status sync never calls hotelyar API while disabled', async () => {
  await withEnv({ HOTELYAR_ENABLED: undefined }, async () => {
    let reportCalls = 0;
    const gds = {
      report: async () => {
        reportCalls++;
        return null;
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sync = new HotelyarStatusSync({} as any, gds as any, {} as any);
    const booking = {
      provider: 'hy',
      status: 'PENDING',
      referenceNo: '12345678',
      providerReserveId: 'R1',
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const outcome = await sync.syncBooking(booking as any, false);
    assert.equal(outcome.result, 'no-change');
    assert.equal(reportCalls, 0, 'gds.report must not be called');
  });
});

test('status sync still inspects hy bookings when explicitly re-enabled', async () => {
  await withEnv({ HOTELYAR_ENABLED: 'true' }, async () => {
    let reportCalls = 0;
    const gds = {
      report: async () => {
        reportCalls++;
        return null;
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sync = new HotelyarStatusSync({} as any, gds as any, {} as any);
    const booking = {
      provider: 'hy',
      status: 'PENDING',
      referenceNo: '12345678',
      providerReserveId: 'R1',
      amount: 1000n,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const outcome = await sync.syncBooking(booking as any, false);
    assert.equal(outcome.result, 'not-found');
    assert.equal(reportCalls, 1);
  });
});
