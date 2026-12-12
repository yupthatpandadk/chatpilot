// ChatPilot server – Update Center: watches GitHub releases and installs new versions.
//
// How an update is installed depends on how the server was installed:
//   CHATPILOT_UPDATER=systemd  (Ubuntu installer)  → writes DATA_DIR/update-request; a systemd unit on the
//                                                     host pulls the release and rebuilds the container.
//   CHATPILOT_UPDATER=windows  (start-server.bat)   → exits with code 42; the .bat downloads the release.
//   anything else                                   → shows instructions instead of an Install button.
'use strict';
const fs = require('fs');
const path = require('path');

const EXIT_FOR_UPDATE = 42;

function parseVersion(v) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(v || ''));
  return m ? [+m[1], +m[2], +m[3]] : [0, 0, 0];
}
function newer(a, b) {
  const x = parseVersion(a); const y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

class UpdateCenter {
  constructor({ env, dataDir, fetchImpl, onAvailable, exit }) {
    this.repo = env.UPDATE_REPO || 'yupthatpandadk/chatpilot';
    this.token = env.GITHUB_TOKEN || '';
    this.mode = env.CHATPILOT_UPDATER || '';
    this.intervalMin = Math.max(5, parseInt(env.UPDATE_CHECK_MINUTES || '30', 10) || 30);
    this.dataDir = dataDir;
    this.fetch = fetchImpl || fetch;
    this.onAvailable = onAvailable || (() => {});
    this.exit = exit || ((code) => process.exit(code));
    this.current = require('../package.json').version;
    this.latest = null;
    this.lastChecked = 0;
    this.lastError = '';
    this.installing = false;
    this.settingsFile = path.join(dataDir, 'update-settings.json');
    try { this.settings = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch (e) { this.settings = { auto: false }; }
    this._notified = '';
  }

  start() {
    setTimeout(() => this.check().catch(() => {}), 15000);
    this._timer = setInterval(() => this.check().catch(() => {}), this.intervalMin * 60000);
  }
  stop() { clearInterval(this._timer); }

  get canSelfUpdate() { return this.mode === 'systemd' || this.mode === 'windows'; }

  async check() {
    try {
      const res = await this.fetch('https://api.github.com/repos/' + this.repo + '/releases/latest', {
        headers: Object.assign({ Accept: 'application/vnd.github+json', 'User-Agent': 'ChatPilot-Server' }, this.token ? { Authorization: 'Bearer ' + this.token } : {}),
      });
      if (!res.ok) throw new Error('GitHub answered ' + res.status);
      const r = await res.json();
      this.latest = {
        version: String(r.tag_name || '').replace(/^v/, ''),
        tag: r.tag_name,
        name: r.name || r.tag_name,
        notes: String(r.body || '').slice(0, 20000),
        url: r.html_url,
        publishedAt: r.published_at,
        assets: (r.assets || []).map((a) => ({ name: a.name, url: a.browser_download_url, size: a.size })),
      };
      this.lastError = '';
    } catch (e) {
      this.lastError = e.message;
    }
    this.lastChecked = Date.now();
    if (this.updateAvailable && this._notified !== this.latest.version) {
      this._notified = this.latest.version;
      this.onAvailable(this.status());
      if (this.settings.auto && this.canSelfUpdate) this.install().catch((e) => console.error('Auto-update failed:', e.message));
    }
    return this.status();
  }

  get updateAvailable() { return !!(this.latest && newer(this.latest.version, this.current)); }

  lastResult() {
    try { return JSON.parse(fs.readFileSync(path.join(this.dataDir, 'update-status.json'), 'utf8')); } catch (e) { return null; }
  }

  status() {
    const asset = (re) => { const a = this.latest && this.latest.assets.find((x) => re.test(x.name)); return a ? a.url : null; };
    return {
      current: this.current,
      latest: this.latest ? this.latest.version : null,
      updateAvailable: this.updateAvailable,
      release: this.latest,
      lastChecked: this.lastChecked,
      lastError: this.lastError,
      repo: this.repo,
      canSelfUpdate: this.canSelfUpdate,
      mode: this.mode || 'manual',
      auto: !!this.settings.auto,
      installing: this.installing,
      lastResult: this.lastResult(),
      downloads: {
        windows: asset(/setup\.exe$/i) || asset(/\.exe$/i),
        windowsPortable: asset(/portable\.exe$/i),
        android: asset(/\.apk$/i),
        server: asset(/Server\.zip$/i),
      },
    };
  }

  setAuto(on) {
    this.settings.auto = !!on;
    fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings));
  }

  /** Install the latest release. Resolves before the server restarts. */
  async install() {
    if (!this.latest) await this.check();
    if (!this.updateAvailable) throw new Error('Already up to date.');
    if (!this.canSelfUpdate) throw new Error('This server was not installed with the ChatPilot installer, so it cannot update itself. See the instructions in the Update Center.');
    if (this.installing) return;
    this.installing = true;
    const tag = this.latest.tag;
    console.log('Installing update', tag);
    if (this.mode === 'systemd') {
      fs.writeFileSync(path.join(this.dataDir, 'update-request'), tag + '\n');
      // The host's updater rebuilds and restarts the container. If nothing happens, allow retrying.
      setTimeout(() => { this.installing = false; }, 10 * 60000);
    } else if (this.mode === 'windows') {
      fs.writeFileSync(path.join(this.dataDir, 'update-request'), tag + '\n');
      setTimeout(() => this.exit(EXIT_FOR_UPDATE), 1500);
    }
  }
}

module.exports = { UpdateCenter, newer, parseVersion, EXIT_FOR_UPDATE };
