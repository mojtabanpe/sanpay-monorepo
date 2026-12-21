import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  MonitorController,
  Reports,
  MonitorFilter,
  destination,
} from '../src/monitor';

@Controller('wallets')
class Fixture {
  @Get(':id') unavailable() {
    throw new ServiceUnavailableException('PRIVATE');
  }
}
test('real Nest route: validation, 429, safe 5xx filter and no reporting 4xx', async (t) => {
  const events: unknown[] = [];
  const module = await Test.createTestingModule({
    controllers: [MonitorController, Fixture],
    providers: [
      {
        provide: Reports,
        useValue: { send: (event: unknown) => events.push(event) },
      },
      { provide: APP_FILTER, useClass: MonitorFilter },
    ],
  }).compile();
  const app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const root = await app.getUrl();
  const config = await fetch(root + '/api/monitor/web');
  assert.equal(config.status, 200);
  assert.equal(config.headers.get('cache-control'), 'no-store');
  const flags = await config.json();
  assert.deepEqual(Object.keys(flags).sort(), ['admin', 'employee', 'store']);
  assert.ok(Object.values(flags).every((value) => typeof value === 'boolean'));
  const post = (body: unknown) =>
    fetch(root + '/api/monitor/errors?private=PRIVATE', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => r.status);
  const event = {
    app: 'employee',
    version: '1.0.29',
    path: 'home',
    kind: 'web',
    code: 'TYPE',
  };
  assert.equal(await post(event), 202);
  assert.equal(await post({ ...event, kind: 'native', code: 'HTTP' }), 202);
  for (const extra of [
    { path: '/home?PRIVATE' },
    { stack: 'PRIVATE' },
    { frames: [{ filename: 'PRIVATE.js', lineno: 3, colno: 4 }] },
    { message: 'PRIVATE' },
    { version: 'PRIVATE' },
    { app: 'api' },
    { code: 'PRIVATE' },
  ])
    assert.equal(await post({ ...event, ...extra }), 400);
  assert.equal(
    (await fetch(root + '/api/wallets/PRIVATE?PRIVATE')).status,
    503,
  );
  assert.equal((await fetch(root + '/api/PRIVATE')).status, 404);
  assert.equal(events.length, 3);
  assert.deepEqual(events[2], {
    app: 'api',
    kind: 'server',
    path: 'wallets',
    code: 'HTTP_503',
  });
  assert.ok(!JSON.stringify(events).includes('PRIVATE'));
  for (let i = 9; i < 30; i++) assert.equal(await post(event), 202);
  assert.equal(await post(event), 429);
});
test('delivery is server-only, credential-free URL and no redirects', async (t) => {
  const previous = process.env.GLITCHTIP_APP_DSN;
  const key = 'example'.repeat(4);
  const dsn = 'https://' + key + '@glitch.sanpai.ir/23';
  t.after(() => {
    if (previous === undefined) delete process.env.GLITCHTIP_APP_DSN;
    else process.env.GLITCHTIP_APP_DSN = previous;
  });
  assert.throws(() => destination(dsn.replace('.ir', '.ir.invalid')));
  assert.throws(() => destination(dsn.replace('https', 'http')));
  const mock = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 200 }),
  );
  process.env.GLITCHTIP_APP_DSN = dsn;
  await new Reports().send({
    app: 'employee',
    version: '1.0.29',
    path: 'home',
    kind: 'web',
    code: 'CHUNK',
  });
  const [url, opts] = mock.mock.calls[0].arguments;
  assert.equal(url, 'https://glitch.sanpai.ir/api/23/store/');
  assert.equal(opts.redirect, 'error');
  assert.ok(!opts.body.includes(key));
  assert.equal(JSON.parse(opts.body).environment, 'production-app');
  assert.equal(JSON.parse(opts.body).message, 'web CHUNK');
});

test('absent DSN is silent and sends nothing', async (t) => {
  const prior = process.env.GLITCHTIP_DSN;
  t.after(() => {
    if (prior === undefined) delete process.env.GLITCHTIP_DSN;
    else process.env.GLITCHTIP_DSN = prior;
  });
  delete process.env.GLITCHTIP_DSN;
  const reports = new Reports();
  const warn = t.mock.method(reports['log'], 'warn', () => undefined);
  const request = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(),
  );
  await reports.send({
    app: 'api',
    kind: 'server',
    code: '500',
    path: 'other',
  });
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(request.mock.callCount(), 0);
});

test('web settings are boolean only and never fall back to server DSN', async (t) => {
  const reports = new Reports();
  const controller = new MonitorController(reports);
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response());
  const names = [
    'GLITCHTIP_APP_DSN',
    'GLITCHTIP_STORE_DSN',
    'GLITCHTIP_DASHBOARD_DSN',
    'GLITCHTIP_DSN',
  ];
  for (const [i, name] of names.entries()) {
    const old = process.env[name];
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
    process.env[name] = 'https://examplekey@glitch.sanpai.ir/' + (i + 1);
  }
  assert.deepEqual(controller.web(), {
    employee: true,
    store: true,
    admin: true,
  });
  const base = {
    kind: 'web',
    version: '1.0.39',
    path: 'other',
    code: 'TYPE',
    frames: [{ filename: 'main.js' as const, lineno: 2, colno: 3 }],
  } as const;
  for (const app of ['employee', 'store', 'admin'] as const) {
    await reports.send({ ...base, frames: [...base.frames], app });
  }
  assert.deepEqual(
    mock.mock.calls.map(({ arguments: [url, opts] }) => [
      url,
      JSON.parse(opts.body).environment,
    ]),
    [
      ['https://glitch.sanpai.ir/api/1/store/', 'production-app'],
      ['https://glitch.sanpai.ir/api/2/store/', 'production-store'],
      ['https://glitch.sanpai.ir/api/3/store/', 'production-dashboard'],
    ],
  );
  assert.deepEqual(
    JSON.parse(mock.mock.calls[0].arguments[1].body).exception.values[0]
      .stacktrace.frames,
    base.frames,
  );
  delete process.env.GLITCHTIP_APP_DSN;
  process.env.GLITCHTIP_STORE_DSN = 'http://examplekey@glitch.sanpai.ir/2';
  process.env.GLITCHTIP_DASHBOARD_DSN = '';
  assert.deepEqual(controller.web(), {
    employee: false,
    store: false,
    admin: false,
  });
  await reports.send({ ...base, frames: [], app: 'employee' });
  assert.equal(mock.mock.callCount(), 3);
});
