import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { createMetrics } from '../src/metrics';

test('metrics are isolated and never include IDs, query values or unmatched URLs', async (t) => {
  const { observe, server } = createMetrics();
  const api = express();
  api.use(observe);
  api.get('/api/orders/:id', (_req, res) => res.sendStatus(200));
  const web = api.listen(0, '127.0.0.1');
  server.listen(0, '127.0.0.1');
  t.after(() => {
    web.close();
    server.close();
  });
  await Promise.all([once(web, 'listening'), once(server, 'listening')]);
  const base = (addr: AddressInfo) => 'http://127.0.0.1:' + addr.port;
  const business = base(web.address() as AddressInfo);
  const scrape = base(server.address() as AddressInfo);
  assert.equal(
    (await fetch(business + '/api/orders/private-id?key=private-data')).status,
    200,
  );
  assert.equal((await fetch(business + '/private-path')).status, 404);
  assert.equal((await fetch(business + '/metrics')).status, 404);
  assert.equal((await fetch(scrape + '/api/orders/1')).status, 404);
  assert.equal(
    (await fetch(scrape + '/metrics', { method: 'POST' })).status,
    404,
  );
  const body = await (await fetch(scrape + '/metrics')).text();
  assert.match(body, /route="\/api\/orders\/:id"/);
  assert.match(body, /route="unmatched"/);
  assert.doesNotMatch(body, /private-|key=/);
});
