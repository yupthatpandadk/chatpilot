const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server/index.js');

// ---- fake Twitch ----
const users = { code_streamer: { id: '100', login: 'streamer' }, code_shared: { id: '200', login: 'chatpilotbot' }, code_own: { id: '300', login: 'mybot' } };
let tokenSeq = 0;
const tokenOwner = {};
const helixCalls = [];
global.fetch = async (url, opts) => {
  opts = opts || {};
  const ok = (data, status) => ({ ok: true, status: status || 200, json: async () => data });
  if (url === 'https://id.twitch.tv/oauth2/token') {
    const p = new URLSearchParams(opts.body);
    const who = p.get('grant_type') === 'authorization_code' ? users[p.get('code')] : tokenOwner[p.get('refresh_token')];
    const at = 'at' + (++tokenSeq) + '_' + who.login; const rt = 'rt' + tokenSeq + '_' + who.login;
    tokenOwner[at] = who; tokenOwner[rt] = who;
    return ok({ access_token: at, refresh_token: rt, expires_in: 14000, scope: [] });
  }
  const auth = (opts.headers || {}).Authorization || '';
  const tok = auth.split(' ')[1];
  if (url === 'https://api.twitch.tv/helix/users') {
    const u = tokenOwner[tok];
    return ok({ data: [{ id: u.id, login: u.login, display_name: u.login.toUpperCase(), profile_image_url: '' }] });
  }
  if (url.startsWith('https://api.twitch.tv/helix/')) { helixCalls.push({ url, method: opts.method, owner: tokenOwner[tok] && tokenOwner[tok].login }); return ok(null, 204); }
  throw new Error('unexpected fetch ' + url);
};

class FakeWS {
  constructor() { this.sent = []; this.readyState = 0; FakeWS.all.push(this); setTimeout(() => { this.readyState = 1; this.onopen(); }, 0); }
  send(l) {
    this.sent.push(l);
    if (l.startsWith('NICK')) { this.nick = l.slice(5); this.push(':tmi.twitch.tv 001 ' + this.nick + ' :Welcome'); }
    if (l.startsWith('PASS')) this.pass = l.slice(5);
    if (l.startsWith('JOIN')) { this.push(':' + this.nick + '!x@x JOIN ' + l.slice(5)); this.push('@room-id=100 :tmi.twitch.tv ROOMSTATE ' + l.slice(5)); }
  }
  push(line) { setTimeout(() => this.onmessage && this.onmessage({ data: line + '\r\n' }), 0); }
  close() { this.readyState = 3; this.onclose && this.onclose(); }
}
FakeWS.all = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('shared bot + own bot end to end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-'));
  const env = { PUBLIC_URL: 'http://127.0.0.1:0', DATA_DIR: dir, TWITCH_CLIENT_ID: 'cid', TWITCH_CLIENT_SECRET: 'sec', ADMIN_LOGINS: 'streamer' };
  const { server, manager } = createServer(env, { WebSocketImpl: FakeWS });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  // Use real HTTP for our own server via node's http module (global fetch is faked).
  const http = require('http');
  const req = (method, p, { cookie, body, headers } = {}) => new Promise((resolve, reject) => {
    const r = http.request(base + p, { method, headers: Object.assign({ cookie: cookie || '' }, body ? { 'content-type': 'application/json' } : {}, headers || {}) }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: d, json: () => JSON.parse(d) }));
    });
    r.on('error', reject); if (body) r.write(JSON.stringify(body)); r.end();
  });
  const H = { 'x-chatpilot': '1' };

  // 1. Not logged in
  assert.strictEqual((await req('GET', '/api/me')).status, 401);
  // 2. Login flow
  let r = await req('GET', '/auth/login');
  assert.strictEqual(r.status, 302);
  const state = new URL(r.headers.location).searchParams.get('state');
  assert.match(r.headers.location, /moderator%3Amanage%3Abanned_users/);
  r = await req('GET', '/auth/callback?code=code_streamer&state=' + state);
  assert.strictEqual(r.status, 302);
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  const me = (await req('GET', '/api/me', { cookie })).json();
  assert.strictEqual(me.login, 'streamer');
  assert.strictEqual(me.isAdmin, true);
  assert.strictEqual(me.bot.sharedReady, false);
  // 3. Starting without any bot fails clearly
  r = await req('POST', '/api/bot', { cookie, body: { enabled: true }, headers: H });
  assert.strictEqual(r.status, 400);
  assert.match(r.json().error, /shared bot is not set up/);
  // 4. CSRF header required
  assert.strictEqual((await req('POST', '/api/bot', { cookie, body: { enabled: true } })).status, 403);
  // 5. Admin connects the shared bot
  r = await req('GET', '/auth/bot?kind=shared', { cookie });
  assert.match(r.headers.location, /force_verify=true/);
  const st2 = new URL(r.headers.location).searchParams.get('state');
  await req('GET', '/auth/callback?code=code_shared&state=' + st2, { cookie });
  assert.strictEqual((await req('GET', '/api/me', { cookie })).json().bot.sharedLogin, 'chatpilotbot');
  // 6. Enable bot: IRC logs in as shared bot
  r = await req('POST', '/api/bot', { cookie, body: { enabled: true }, headers: H });
  assert.strictEqual(r.status, 200, r.text);
  await wait(50);
  let ws = FakeWS.all[FakeWS.all.length - 1];
  assert.strictEqual(ws.nick, 'chatpilotbot');
  assert.match(ws.pass, /oauth:at\d+_chatpilotbot/);
  assert.ok(ws.sent.includes('JOIN #streamer'));
  // 7. Command works and config edits apply live
  const cfg = (await req('GET', '/api/config', { cookie })).json();
  cfg.commands.push({ id: 'x1', name: 'ping', aliases: [], response: 'pong {user}', permission: 'everyone', cooldown: 0, userCooldown: 0, enabled: true, uses: 0 });
  cfg.moderation.bannedWords = { enabled: true, words: ['spoiler'], action: 'delete', duration: 5 };
  assert.strictEqual((await req('PUT', '/api/config', { cookie, body: cfg, headers: H })).status, 200);
  ws.push('@display-name=Viewer;id=m1;user-id=55 :viewer!v@v PRIVMSG #streamer :!ping');
  ws.push('@display-name=Troll;id=m2;user-id=66 :troll!t@t PRIVMSG #streamer :big spoiler here');
  await wait(100);
  assert.ok(ws.sent.some((l) => l === 'PRIVMSG #streamer :pong Viewer'), ws.sent.join('\n'));
  // moderation used the broadcaster's token, acting as the broadcaster
  const del = helixCalls.find((c) => c.method === 'DELETE');
  assert.strictEqual(del.owner, 'streamer');
  assert.match(del.url, /broadcaster_id=100&moderator_id=100&message_id=m2/);
  // 8. Switch to own bot
  r = await req('GET', '/auth/bot?kind=own', { cookie });
  const st3 = new URL(r.headers.location).searchParams.get('state');
  await req('GET', '/auth/callback?code=code_own&state=' + st3, { cookie });
  await wait(50);
  ws = FakeWS.all[FakeWS.all.length - 1];
  assert.strictEqual(ws.nick, 'mybot');
  assert.strictEqual((await req('GET', '/api/me', { cookie })).json().bot.mode, 'own');
  // 9. Back to shared
  r = await req('POST', '/api/bot/use-shared', { cookie, headers: H });
  await wait(50);
  assert.strictEqual(FakeWS.all[FakeWS.all.length - 1].nick, 'chatpilotbot');
  // 10. Data persisted (restart picks it up), tokens not served to the browser
  const meText = (await req('GET', '/api/me', { cookie })).text + (await req('GET', '/api/config', { cookie })).text;
  assert.ok(!/at\d+_/.test(meText), 'tokens leaked to the client');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'channels', '100.json'), 'utf8'));
  assert.strictEqual(saved.enabled, true);
  assert.ok(saved.config.commands.find((c) => c.name === 'ping'));
  // 11. Server serves its own address for the apps
  assert.match((await req('GET', '/js/config.js')).text, /CHATPILOT_SERVER = "http:\/\/127\.0\.0\.1:0"/);
  // 12. Path traversal blocked
  assert.notStrictEqual((await req('GET', '/../server/index.js')).status, 200);
  // 13. Logout
  await req('POST', '/api/logout', { cookie, headers: H });
  assert.strictEqual((await req('GET', '/api/me', { cookie })).status, 401);

  manager.stopAll();
  server.close();
});

test('expired tokens are refreshed automatically', async () => {
  const { TwitchAuth } = require('../server/twitch.js');
  const a = new TwitchAuth({ clientId: 'c', clientSecret: 's', redirectUri: 'x' });
  tokenOwner.rt_old = users.code_own;
  const rec = { access_token: 'old', refresh_token: 'rt_old', expires_at: Date.now() + 1000 };
  let saved = 0;
  const [t1, t2] = await Promise.all([a.getAccessToken(rec, () => saved++), a.getAccessToken(rec, () => saved++)]);
  assert.strictEqual(t1, t2);
  assert.match(t1, /_mybot$/);
  assert.strictEqual(saved, 1);
});
