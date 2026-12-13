#!/usr/bin/env node
// Points the phone apps at the ChatPilot server: node scripts/set-server.js [https://your-server]
// Without an argument it uses the address in web/js/config.js.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const cfgJs = path.join(root, 'web', 'js', 'config.js');
let url = process.argv[2];
if (url) {
  url = url.replace(/\/+$/, '');
  fs.writeFileSync(cfgJs, fs.readFileSync(cfgJs, 'utf8').replace(/window\.CHATPILOT_SERVER = .*;/, 'window.CHATPILOT_SERVER = ' + JSON.stringify(url) + ';'));
} else {
  const m = /window\.CHATPILOT_SERVER = '([^']*)'|window\.CHATPILOT_SERVER = "([^"]*)"/.exec(fs.readFileSync(cfgJs, 'utf8'));
  url = m ? (m[1] || m[2] || '') : '';
}
const capFile = path.join(root, 'capacitor.config.json');
const cap = JSON.parse(fs.readFileSync(capFile, 'utf8'));
const nav = ['id.twitch.tv', 'www.twitch.tv', 'passport.twitch.tv', '*.twitch.tv', 'id.kick.com', 'kick.com', '*.kick.com'];
if (url) {
  cap.server.url = url;
  nav.unshift(new URL(url).host);
} else {
  delete cap.server.url;
}
cap.server.allowNavigation = nav;
fs.writeFileSync(capFile, JSON.stringify(cap, null, 2) + '\n');
console.log(url ? 'Apps will open ' + url : 'No server address set yet (web/js/config.js).');
