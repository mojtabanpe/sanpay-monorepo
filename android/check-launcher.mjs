import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const [aapt, apk] = process.argv.slice(2);
const tree = execFileSync(aapt, ['dump', 'xmltree', apk, 'AndroidManifest.xml'], {
  encoding: 'utf8',
});
const activities = tree.split(/E: activity /).slice(1).map(block =>
  block.split('E: ')[0].match(/android:name\([^)]+\)="([^"]+)"/)?.[1],
);

// Browser Helper 2.7.4 toggles the settings component even without a TWA provider.
for (const name of ['LauncherActivity', 'ManageDataLauncherActivity']) {
  assert.ok(activities.includes('com.google.androidbrowserhelper.trusted.' + name),
    'Missing activity in packaged manifest: ' + name);
}
