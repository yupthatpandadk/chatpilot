#!/usr/bin/env node
// ChatPilot headless runner: run the bot 24/7 on a server or Raspberry Pi (Node 22+).
// 1. In the app: Settings → Backup → Export settings.  2. node headless/run.js chatpilot-yourchannel.json
const fs = require('fs');
const path = require('path');
const { BotEngine } = require('../web/js/bot.js');

const file = path.resolve(process.argv[2] || 'chatpilot.json');
if (!fs.existsSync(file)) {
  console.error('Settings file not found: ' + file + '\nExport it from the app (Settings → Backup) and pass its path.');
  process.exit(1);
}
if (typeof WebSocket === 'undefined') { console.error('Node 22 or newer is required.'); process.exit(1); }

const engine = new BotEngine(JSON.parse(fs.readFileSync(file, 'utf8')), {
  save: (cfg) => fs.writeFileSync(file, JSON.stringify(cfg, null, 2)),
});
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
engine.on('log', (l) => console.log(stamp(), '[' + l.level + ']', l.text));
engine.on('state', (s) => console.log(stamp(), '[state]', s));
engine.on('message', (m) => { if (process.env.SHOW_CHAT) console.log(stamp(), m.displayName + ':', m.text); });

engine.start().catch((e) => { console.error(e.message); process.exit(1); });
process.on('SIGINT', () => { engine.stop(); process.exit(0); });
process.on('SIGTERM', () => { engine.stop(); process.exit(0); });
