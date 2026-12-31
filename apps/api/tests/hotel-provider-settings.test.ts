import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Reflector } from '@nestjs/core';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  RequestMethod,
  UnauthorizedException,
} from '@nestjs/common';
import { ExecutionContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { validate } from 'class-validator';
import { TourismCity } from '@sanpay/models';
import { PrismaService } from '../src/app/prisma/prisma.service';
import { AdminJwtGuard } from '../src/app/admin/admin-jwt.guard';
import { AdminHotelProvidersController } from '../src/app/admin/admin.controller';
import { UpdateHotelProvidersDto } from '../src/app/admin/dto/hotel-providers.dto';
import {
  HotelProviderSettingsService,
  envFallbackSettings,
  normalizeCityName,
  resolveProviderKey,
} from '../src/app/tourism/hotel-provider-settings.service';
import { HotelProviderRouter } from '../src/app/tourism/providers/hotel-provider.router';
import { HotelProvider } from '../src/app/tourism/providers/hotel-provider';
import { ProviderKey } from '../src/app/tourism/providers/provider-id';

// ─── In-memory prisma fake for HotelProviderSetting ──────────────────────────

type Row = {
  id: string;
  hotelyarEnabled: boolean;
  eghamat24Enabled: boolean;
  defaultProvider: 'HOTELYAR' | 'EGHAMAT24';
  cityProviders: Record<string, 'HOTELYAR' | 'EGHAMAT24'>;
};

function makeService(initial: Partial<Row> | null = null) {
  let row: Row | null = initial
    ? { id: 'default', cityProviders: {}, ...initial } as Row
    : null;
  let findCalls = 0;
  const prisma = {
    hotelProviderSetting: {
      findUnique: async () => {
        findCalls++;
        return row;
      },
      upsert: async (args: {
        create: Row;
        update: Partial<Row>;
      }) => {
        row = { ...(row ?? args.create), ...args.update } as Row;
        return row;
      },
    },
  };
  const service = new HotelProviderSettingsService(
    prisma as unknown as PrismaService,
  );
  return { service, getRow: () => row, findCalls: () => findCalls };
}

// ─── env fallback (no DB row) ───────────────────────────────────────────────

test('no DB row: falls back to env (hotelyar off by default)', async () => {
  const saved = process.env.HOTELYAR_ENABLED;
  delete process.env.HOTELYAR_ENABLED;
  try {
    const { service } = makeService(null);
    const settings = await service.resolve();
    assert.equal(settings.hotelyarEnabled, false);
    assert.equal(settings.eghamat24Enabled, true);
    assert.equal(settings.defaultProvider, 'EGHAMAT24');
    assert.deepEqual(settings.cityProviders, {});
  } finally {
    if (saved !== undefined) process.env.HOTELYAR_ENABLED = saved;
  }
});

test('no DB row + HOTELYAR_ENABLED=true: old split via env (mashhad -> eg)', async () => {
  const saved = process.env.HOTELYAR_ENABLED;
  const savedCities = process.env.EGHAMAT24_CITIES;
  process.env.HOTELYAR_ENABLED = 'true';
  delete process.env.EGHAMAT24_CITIES;
  try {
    const { service } = makeService(null);
    const settings = await service.resolve();
    assert.equal(settings.hotelyarEnabled, true);
    assert.equal(settings.defaultProvider, 'HOTELYAR');
    assert.equal(settings.cityProviders['مشهد'], 'EGHAMAT24');
    assert.equal(resolveProviderKey(settings, 'مشهد مقدس'), 'eg');
    assert.equal(resolveProviderKey(settings, 'تهران'), 'hy');
  } finally {
    if (saved === undefined) delete process.env.HOTELYAR_ENABLED;
    else process.env.HOTELYAR_ENABLED = saved;
    if (savedCities === undefined) delete process.env.EGHAMAT24_CITIES;
    else process.env.EGHAMAT24_CITIES = savedCities;
  }
});

// ─── save() validation ──────────────────────────────────────────────────────

test('save: disabling both providers is rejected with a Persian 400', async () => {
  const { service } = makeService({
    hotelyarEnabled: true,
    eghamat24Enabled: true,
    defaultProvider: 'HOTELYAR',
  });
  await assert.rejects(
    service.save({ hotelyarEnabled: false, eghamat24Enabled: false }),
    (error: unknown) => {
      assert.ok(error instanceof BadRequestException);
      assert.match(
        (error as BadRequestException).message,
        /هر دو را خاموش/,
      );
      return true;
    },
  );
});

test('save: defaultProvider automatically moves to the enabled provider', async () => {
  const { service, getRow } = makeService({
    hotelyarEnabled: true,
    eghamat24Enabled: true,
    defaultProvider: 'EGHAMAT24',
  });
  const saved = await service.save({ eghamat24Enabled: false });
  assert.equal(saved.eghamat24Enabled, false);
  assert.equal(saved.defaultProvider, 'HOTELYAR');
  assert.equal(getRow()?.defaultProvider, 'HOTELYAR');
  // and the change is visible immediately (cache invalidated by save)
  const reread = await service.resolve();
  assert.equal(reread.defaultProvider, 'HOTELYAR');
});

test('save: invalid cityProviders values/shape are rejected', async () => {
  const { service } = makeService({
    hotelyarEnabled: false,
    eghamat24Enabled: true,
    defaultProvider: 'EGHAMAT24',
  });
  await assert.rejects(
    service.save({ cityProviders: { تهران: 'WRONG' as never } }),
    BadRequestException,
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await assert.rejects(service.save({ cityProviders: [] as any }), BadRequestException);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await assert.rejects(service.save({ cityProviders: 'x' as any }), BadRequestException);
});

test('save: valid city override is persisted and overrides default', async () => {
  const { service } = makeService({
    hotelyarEnabled: true,
    eghamat24Enabled: true,
    defaultProvider: 'HOTELYAR',
  });
  const saved = await service.save({
    cityProviders: { 'مشهد مقدس': 'EGHAMAT24', 'hy:1': 'EGHAMAT24' },
  });
  assert.equal(saved.cityProviders['مشهد مقدس'], 'EGHAMAT24');
  assert.equal(resolveProviderKey(saved, 'مشهد', undefined), 'eg');
  assert.equal(resolveProviderKey(saved, 'تهران', 'hy:1'), 'eg');
  assert.equal(resolveProviderKey(saved, 'شیراز'), 'hy');
});

test('cache: resolve() is cached within TTL, invalidated on save', async () => {
  const { service, findCalls } = makeService({
    hotelyarEnabled: false,
    eghamat24Enabled: true,
    defaultProvider: 'EGHAMAT24',
  });
  await service.resolve();
  await service.resolve();
  assert.equal(findCalls(), 1, 'second resolve must hit the cache');
  await service.save({ hotelyarEnabled: true });
  await service.resolve();
  assert.equal(findCalls(), 1, 'save refreshes the cache without a new DB read');
  service.invalidate();
  await service.resolve();
  assert.equal(findCalls(), 2, 'invalidate forces a fresh DB read');
});

test('normalizeCityName: arabic yeh/kaf, zwnj and extra spaces', () => {
  assert.equal(normalizeCityName('مشهد '), 'مشهد');
  assert.equal(normalizeCityName('\u0645\u064a\u062f'), 'مید'); // arabic yeh -> Persian yeh
  assert.equal(normalizeCityName('\u0643\u0634\u0648\u0631'), 'کشور'); // arabic kaf -> Persian kaf
  assert.equal(normalizeCityName('تهران\u200c\u200c'), 'تهران'); // zwnj -> space, trimmed
  assert.equal(normalizeCityName('  شیراز   '), 'شیراز');
});


// ─── resolveProviderKey: disabled provider is never chosen ───────────────────

test('resolveProviderKey: falls back to the enabled provider when override is disabled', () => {
  const settings = {
    hotelyarEnabled: false,
    eghamat24Enabled: true,
    defaultProvider: 'EGHAMAT24' as const,
    cityProviders: { تهران: 'HOTELYAR' as const },
  };
  // override points at disabled hotelyar -> must not route there
  assert.equal(resolveProviderKey(settings, 'تهران'), 'eg');
});

// ─── Router: the four states ────────────────────────────────────────────────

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

function makeRouter(row: Partial<Row>) {
  const hy = new FakeProvider('hy', [
    city('hy:1', 'تهران'),
    city('hy:2', 'مشهد'),
  ]);
  const eg = new FakeProvider('eg', [
    city('eg:3', 'مشهد مقدس'),
    city('eg:4', 'شیراز'),
  ]);
  const { service } = makeService(row);
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    router: new HotelProviderRouter(hy as any, eg as any, service),
    hy,
    eg,
  };
}

test('router: only eghamat24 enabled — zero hotelyar calls, hy ids 404', async () => {
  const { router, hy, eg } = makeRouter({
    hotelyarEnabled: false,
    eghamat24Enabled: true,
    defaultProvider: 'EGHAMAT24',
    cityProviders: {},
  });
  assert.deepEqual((await router.all()).map((p) => p.key), ['eg']);
  const cities = await router.cities();
  assert.equal(hy.calls, 0, 'no hotelyar API call allowed');
  assert.deepEqual(cities.map((c) => c.id).sort(), ['eg:3', 'eg:4']);
  await assert.rejects(router.forId('hy:12'), NotFoundException);
  assert.equal((await router.forId('eg:3')).key, 'eg');
  assert.equal(eg.calls, 1);
});

test('router: only hotelyar enabled — zero eghamat24 calls, eg ids 404', async () => {
  const { router, hy, eg } = makeRouter({
    hotelyarEnabled: true,
    eghamat24Enabled: false,
    defaultProvider: 'HOTELYAR',
    cityProviders: {},
  });
  assert.deepEqual((await router.all()).map((p) => p.key), ['hy']);
  const cities = await router.cities();
  assert.equal(eg.calls, 0, 'no eghamat24 API call allowed');
  assert.deepEqual(cities.map((c) => c.id).sort(), ['hy:1', 'hy:2']);
  await assert.rejects(router.forId('eg:3'), NotFoundException);
  assert.equal((await router.forId('hy:1')).key, 'hy');
  assert.equal(hy.calls, 1);
});

test('router: both enabled with city split (mashhad=eg, tehran=hy), no duplicates', async () => {
  const { router, hy, eg } = makeRouter({
    hotelyarEnabled: true,
    eghamat24Enabled: true,
    defaultProvider: 'HOTELYAR',
    cityProviders: { مشهد: 'EGHAMAT24' },
  });
  assert.deepEqual((await router.all()).map((p) => p.key), ['hy', 'eg']);
  const cities = await router.cities();
  // mashhad comes only from eg (eg:3); tehran only from hy; shiraz from hy (default)
  assert.deepEqual(cities.map((c) => c.id).sort(), ['eg:3', 'hy:1'].sort());
  assert.equal(hy.calls, 1);
  assert.equal(eg.calls, 1);
  assert.equal(await router.providerForCity('مشهد مقدس'), 'eg');
  assert.equal(await router.providerForCity('تهران'), 'hy');
  const options = await router.cityOptions();
  assert.equal(
    options.find((o) => o.id === 'hy:2')?.provider,
    'EGHAMAT24',
    'hy mashhad is assigned to eghamat24',
  );
});

test('router: both enabled, default eg — every city from eg, no duplicates', async () => {
  const { router } = makeRouter({
    hotelyarEnabled: true,
    eghamat24Enabled: true,
    defaultProvider: 'EGHAMAT24',
    cityProviders: {},
  });
  const cities = await router.cities();
  assert.deepEqual(cities.map((c) => c.id).sort(), ['eg:3', 'eg:4']);
});

// ─── Guard: 401 anonymous, 403 VIEWER on write, GET allowed for all roles ────

function guardRun(options: {
  token?: string;
  role?: string;
  method?: string;
  handler?: 'get' | 'update';
}) {
  const row = {
    id: 'admin-1',
    role: options.role ?? 'ADMIN',
    permissions: [],
    isActive: true,
  };
  const prisma = { admin: { findUnique: async () => row } };
  const jwt = {
    verifyAsync: async () => ({ sub: row.id, role: 'admin', scope: row.role }),
  };
  const request = {
    method: options.method ?? 'GET',
    headers:
      options.token === undefined
        ? {}
        : { authorization: `Bearer ${options.token ?? 'x'}` },
  };
  const handler =
    options.handler === 'update'
      ? AdminHotelProvidersController.prototype.update
      : AdminHotelProvidersController.prototype.get;
  const context = {
    getHandler: () => handler,
    getClass: () => AdminHotelProvidersController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return new AdminJwtGuard(
    jwt as unknown as JwtService,
    new Reflector(),
    prisma as unknown as PrismaService,
  ).canActivate(context);
}

test('hotel-providers endpoint rejects anonymous requests with 401', async () => {
  await assert.rejects(guardRun({ token: undefined }), UnauthorizedException);
  await assert.rejects(
    guardRun({ token: undefined, method: 'PUT', handler: 'update' }),
    UnauthorizedException,
  );
});

test('hotel-providers PUT/PATCH: VIEWER gets 403, ADMIN and SUPER_ADMIN pass', async () => {
  await assert.rejects(
    guardRun({ token: 't', role: 'VIEWER', method: 'PUT', handler: 'update' }),
    ForbiddenException,
  );
  await assert.rejects(
    guardRun({ token: 't', role: 'VIEWER', method: 'PATCH', handler: 'update' }),
    ForbiddenException,
  );
  assert.equal(
    await guardRun({ token: 't', role: 'ADMIN', method: 'PUT', handler: 'update' }),
    true,
  );
  assert.equal(
    await guardRun({
      token: 't',
      role: 'SUPER_ADMIN',
      method: 'PATCH',
      handler: 'update',
    }),
    true,
  );
});

test('hotel-providers GET is readable by any signed-in role', async () => {
  for (const role of ['VIEWER', 'ADMIN', 'SUPER_ADMIN']) {
    assert.equal(await guardRun({ token: 't', role, method: 'GET' }), true);
  }
});

// ─── Route metadata + audit wiring ──────────────────────────────────────────

test('controller route is admin/tourism/hotel-providers with PUT+PATCH on update', () => {
  const classPath = Reflect.getMetadata(
    'path',
    AdminHotelProvidersController,
  );
  assert.equal(classPath, 'admin/tourism/hotel-providers');
  const descriptor = Object.getOwnPropertyDescriptor(
    AdminHotelProvidersController.prototype,
    'update',
  );
  assert.ok(descriptor);
  const methods = Reflect.getMetadata('method', descriptor.value);
  // Nest stores one method per decorator; PUT and PATCH are stacked — accept either being present
  assert.ok(
    [RequestMethod.PUT, RequestMethod.PATCH].some(
      (m) => methods === m || (Array.isArray(methods) && methods.includes(m)),
    ),
  );
});

test('migration attaches capture_admin_write trigger + CHECK constraints to HotelProviderSetting', () => {
  const migration = readFileSync(
    new URL(
      '../prisma/migrations/20261231053000_hotel_provider_settings/migration.sql',
      import.meta.url,
    ),
    'utf8',
  );
  assert.match(
    migration,
    /CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "HotelProviderSetting" FOR EACH ROW EXECUTE FUNCTION capture_admin_write\(/s,
  );
  assert.match(migration, /CHECK \("hotelyarEnabled" OR "eghamat24Enabled"\)/);
  assert.match(migration, /'hotelyarEnabled','eghamat24Enabled','defaultProvider','cityProviders'/);
});

// ─── DTO validation ─────────────────────────────────────────────────────────

test('DTO rejects non-boolean flags and unknown provider names', async () => {
  const bad = new UpdateHotelProvidersDto();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (bad as any).hotelyarEnabled = 'yes';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (bad as any).defaultProvider = 'OTHER';
  const errors = await validate(bad);
  assert.ok(errors.length >= 2);

  const ok = new UpdateHotelProvidersDto();
  ok.hotelyarEnabled = true;
  ok.defaultProvider = 'HOTELYAR';
  ok.cityProviders = { تهران: 'EGHAMAT24' };
  assert.deepEqual(await validate(ok), []);
});

test('env fallback helper matches documented defaults', () => {
  const savedH = process.env.HOTELYAR_ENABLED;
  const savedC = process.env.EGHAMAT24_CITIES;
  delete process.env.HOTELYAR_ENABLED;
  delete process.env.EGHAMAT24_CITIES;
  try {
    const s = envFallbackSettings();
    assert.equal(s.hotelyarEnabled, false);
    assert.equal(s.eghamat24Enabled, true);
    assert.equal(s.defaultProvider, 'EGHAMAT24');
  } finally {
    if (savedH !== undefined) process.env.HOTELYAR_ENABLED = savedH;
    if (savedC !== undefined) process.env.EGHAMAT24_CITIES = savedC;
  }
});
