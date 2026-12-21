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
  for (let i = 8; i < 30; i++) assert.equal(await post(event), 202);
  assert.equal(await post(event), 429);
});
test('delivery is server-only, credential-free URL and no redirects', async (t) => {
  const previous = process.env.GLITCHTIP_DSN;
  const key = 'example'.repeat(4);
  const dsn = 'https://' + key + '@glitch.sanpai.ir/23';
  t.after(() => {
    if (previous === undefined) delete process.env.GLITCHTIP_DSN;
    else process.env.GLITCHTIP_DSN = previous;
  });
  assert.throws(() => destination(dsn.replace('.ir', '.ir.invalid')));
  assert.throws(() => destination(dsn.replace('https', 'http')));
  const mock = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 200 }),
  );
  process.env.GLITCHTIP_DSN = dsn;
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
