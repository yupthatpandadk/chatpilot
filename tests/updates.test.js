const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { UpdateCenter, newer } = require('../server/updates.js');

const release = (tag) => async (url) => {
  assert.match(url, /api\.github\.com\/repos\/owner\/repo\/releases\/latest/);
  return { ok: true, json: async () => ({ tag_name: tag, name: 'ChatPilot ' + tag, body: '## Hi\n- thing', html_url: 'https://github.com/owner/repo/releases/' + tag, published_at: '2026-12-12T00:00:00Z',
    assets: [{ name: 'ChatPilot-9.9.9-setup.exe', browser_download_url: 'https://x/setup.exe' }, { name: 'ChatPilot-android.apk', browser_download_url: 'https://x/app.apk' }, { name: 'ChatPilot-Server.zip', browser_download_url: 'https://x/s.zip' }] }) };
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cpu-'));

test('version compare', () => {
  assert.ok(newer('2.10.0', '2.9.9'));
  assert.ok(!newer('2.1.0', '2.1.0'));
  assert.ok(newer('v3.0.0', '2.99.99'));
});

test('detects a newer release and notifies once', async () => {
  let notified = 0;
  const u = new UpdateCenter({ env: { UPDATE_REPO: 'owner/repo' }, dataDir: tmp(), fetchImpl: release('v99.0.0'), onAvailable: () => notified++ });
  await u.check(); await u.check();
  const s = u.status();
  assert.strictEqual(s.updateAvailable, true);
  assert.strictEqual(s.latest, '99.0.0');
  assert.strictEqual(s.downloads.windows, 'https://x/setup.exe');
  assert.strictEqual(s.downloads.android, 'https://x/app.apk');
  assert.strictEqual(notified, 1);
  assert.strictEqual(s.canSelfUpdate, false);
  await assert.rejects(u.install(), /cannot update itself/);
});

test('same version is up to date', async () => {
  const u = new UpdateCenter({ env: { UPDATE_REPO: 'owner/repo' }, dataDir: tmp(), fetchImpl: release('v' + require('../package.json').version) });
  await u.check();
  assert.strictEqual(u.status().updateAvailable, false);
});

test('systemd mode writes an update request for the host', async () => {
  const dir = tmp();
  const u = new UpdateCenter({ env: { UPDATE_REPO: 'owner/repo', CHATPILOT_UPDATER: 'systemd' }, dataDir: dir, fetchImpl: release('v99.0.0') });
  await u.check();
  await u.install();
  assert.strictEqual(fs.readFileSync(path.join(dir, 'update-request'), 'utf8').trim(), 'v99.0.0');
  assert.strictEqual(u.status().installing, true);
});

test('windows mode exits with code 42 for start-server.bat', async () => {
  let code = null;
  const u = new UpdateCenter({ env: { UPDATE_REPO: 'owner/repo', CHATPILOT_UPDATER: 'windows' }, dataDir: tmp(), fetchImpl: release('v99.0.0'), exit: (c) => { code = c; } });
  await u.check();
  await u.install();
  await new Promise((r) => setTimeout(r, 1700));
  assert.strictEqual(code, 42);
});

test('auto-update installs as soon as a release appears', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'update-settings.json'), '{"auto":true}');
  const u = new UpdateCenter({ env: { UPDATE_REPO: 'owner/repo', CHATPILOT_UPDATER: 'systemd' }, dataDir: dir, fetchImpl: release('v99.0.0') });
  await u.check();
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(fs.existsSync(path.join(dir, 'update-request')));
});

test('GitHub errors are reported, not thrown', async () => {
  const u = new UpdateCenter({ env: {}, dataDir: tmp(), fetchImpl: async () => ({ ok: false, status: 403 }) });
  const s = await u.check();
  assert.match(s.lastError, /403/);
  assert.strictEqual(s.updateAvailable, false);
});
