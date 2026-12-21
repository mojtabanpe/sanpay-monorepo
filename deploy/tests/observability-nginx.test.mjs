import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('nginx preview handles symlinks, ignores comments and refuses partially matched or shared hosts', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sanpay-nginx-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'sites-enabled'));
  const conf = join(root, 'sample');
  symlinkSync(conf, join(root, 'sites-enabled', 'active'));
  const script = fileURLToPath(
    new URL('../update-nginx-observability.sh', import.meta.url),
  );
  const run = (text) => {
    writeFileSync(conf, text);
    const result = spawnSync('bash', [script, '--dry-run', root], {
      encoding: 'utf8',
    });
    assert.equal(readFileSync(conf, 'utf8'), text);
    return result;
  };
  const mon =
    'server { listen 443 ssl; server_name monitoring.sanpai.ir; location / { return 200 "}"; } }';
  const gt = 'server { listen [::]:443 ssl; server_name glitch.sanpai.ir; }';
  const ok = run(
    mon + '\n' + gt + '\nserver { listen 80; server_name glitch.sanpai.ir; }',
  );
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /DRY RUN: 1 file/);
  assert.notEqual(run(mon + '\n# ' + gt).status, 0);
  assert.notEqual(
    run(mon + gt.replace('glitch.', 'other.example glitch.')).status,
    0,
  );
  assert.notEqual(run(mon + gt + gt).status, 0);
});
