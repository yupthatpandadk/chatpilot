// ChatPilot server – tiny JSON-file storage. One file per channel, plus the shared bot and sessions.
// Writes are atomic (write to temp file, then rename) so a crash can't corrupt data.
'use strict';
const fs = require('fs');
const path = require('path');

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, 'channels'), { recursive: true });
    this.channels = new Map();
    for (const f of fs.readdirSync(path.join(dir, 'channels'))) {
      if (!f.endsWith('.json')) continue;
      try {
        const c = JSON.parse(fs.readFileSync(path.join(dir, 'channels', f), 'utf8'));
        this.channels.set(c.id, c);
      } catch (e) { console.error('Skipping unreadable channel file', f, e.message); }
    }
    this.shared = this._read('shared-bot.json', null);
    this.sessions = this._read('sessions.json', {});
  }

  _read(name, fallback) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8')); } catch (e) { return fallback; }
  }

  _write(rel, data) {
    const file = path.join(this.dir, rel);
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  getChannel(id) { return this.channels.get(String(id)) || null; }
  allChannels() { return Array.from(this.channels.values()); }
  saveChannel(c) { this.channels.set(String(c.id), c); this._write(path.join('channels', c.id + '.json'), c); }

  getShared() { return this.shared; }
  saveShared(s) { this.shared = s; this._write('shared-bot.json', s); }

  saveSessions() {
    clearTimeout(this._sessTimer);
    this._sessTimer = setTimeout(() => this._write('sessions.json', this.sessions), 200);
  }
}

module.exports = { Store };
