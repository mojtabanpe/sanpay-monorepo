import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  statSync,
  existsSync,
  copyFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test(
  'setup guards staging, preserves private runtime, verifies role before enabling monitoring',
  { skip: process.getuid() === 0 },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'sanpay-setup-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'deploy'));
    copyFileSync(
      new URL('../setup-observability.sh', import.meta.url),
      join(root, 'deploy/setup.sh'),
    );
    writeFileSync(join(root, '.env.production'), '');
    const bin = (name, body) =>
      writeFileSync(join(root, name), '#!/bin/sh\n' + body, { mode: 0o700 });
    bin(
      'systemctl',
      `case "$*" in
   *EnvironmentFiles*) exit 0;;
   *User*) id -un;;
   *WorkingDirectory*) pwd;;
   *Environment*) echo DEPLOY_BRANCH=$BRANCH;;
 esac`,
    );
    bin('docker', 'case "$*" in *postgres*) echo "$ROLE_OK";; esac');
    bin(
      'getfacl',
      `case "$*" in *grafana*) uid=472;; *) uid=65534;; esac
 printf "user::rw-\\nuser:%s:r--\\ngroup::---\\nmask::r--\\nother::---\\n" "$uid"`,
    );
    const run = (branch, role = 'f') =>
      spawnSync('bash', ['deploy/setup.sh'], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: root + ':' + process.env.PATH,
          BRANCH: branch,
          ROLE_OK: role,
        },
      });
    const config = join(root, '.deploy/glitchtip/runtime.env');
    const mon = join(root, '.deploy/monitoring');
    assert.notEqual(run('staging').status, 0);
    assert.ok(!existsSync(config));
    const first = run('master');
    assert.equal(first.status, 0, first.stderr);
    assert.equal(statSync(config).mode & 0o777, 0o600);
    const before = readFileSync(config, 'utf8');
    assert.ok(
      /^GT_DB_PASSWORD=[a-f0-9]{64}\nGT_SECRET_KEY=[a-f0-9]{96}\n$/.test(
        before,
      ),
    );
    assert.ok(existsSync(join(root, '.deploy/glitchtip/enabled')));
    assert.ok(!existsSync(join(mon, 'enabled')));
    mkdirSync(mon, { mode: 0o700 });
    for (const name of ['grafana_password', 'pg_monitor_password'])
      writeFileSync(join(mon, name), 'fixture', { mode: 0o600 });
    assert.equal(run('master').status, 0);
    assert.ok(!existsSync(join(mon, 'enabled')));
    const again = run('master', 't');
    assert.equal(again.status, 0, again.stderr);
    assert.ok(existsSync(join(mon, 'enabled')));
    assert.ok(before === readFileSync(config, 'utf8'));
  },
);
