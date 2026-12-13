const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createServer } = require('../server/index.js');

// ---- fake Kick ----
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const kickUsers = { code_streamer: { user_id: 5000, name: 'KickStreamer', slug: 'kickstreamer' }, code_mybot: { user_id: 7000, name: 'MyKickBot', slug: 'mykickbot' } };
const owner = {};
const calls = [];
let subs = [];
let seq = 0;
const ok = (data, status) => ({ ok: true, status: status || 200, json: async () => data });
const fakeFetch = async (url, opts) => {
  opts = opts || {};
  const auth = ((opts.headers || {}).Authorization || '').split(' ')[1];
  calls.push({ url, method: opts.method || 'GET', body: opts.body, who: owner[auth] && owner[auth].slug });
  if (url === 'https://id.kick.com/oauth/token') {
    const p = new URLSearchParams(opts.body);
    if (p.get('grant_type') === 'authorization_code') assert.ok(p.get('code_verifier'), 'PKCE verifier sent');
    const u = kickUsers[p.get('code')];
    const at = 'kat' + (++seq); owner[at] = u;
    return ok({ access_token: at, refresh_token: 'krt' + seq, expires_in: 7200, scope: 'user:read chat:write' });
  }
  if (url === 'https://api.kick.com/public/v1/public-key') return ok({ data: { public_key: pem } });
  if (url === 'https://api.kick.com/public/v1/users') { const u = owner[auth]; return ok({ data: [{ user_id: u.user_id, name: u.name, profile_picture: '' }] }); }
  if (url.startsWith('https://api.kick.com/public/v1/channels?')) {
    if (url.includes('broadcaster_user_id=7000')) return ok({ data: [{ broadcaster_user_id: 7000, slug: 'mykickbot', category: null, stream: { is_live: false } }] });
    return ok({ data: [{ broadcaster_user_id: 5000, slug: 'kickstreamer', category: { name: 'Just Chatting' }, stream: { is_live: true, start_time: new Date(Date.now() - 600000).toISOString() } }] });
  }
  if (url === 'https://api.kick.com/public/v1/events/subscriptions') {
    if ((opts.method || 'GET') === 'GET') return ok({ data: subs });
    for (const e of JSON.parse(opts.body).events) subs.push({ event: e.name, method: 'webhook' });
    return ok({ data: [] });
  }
  if (url === 'https://api.kick.com/public/v1/chat') return ok({ data: { is_sent: true, message_id: 'sent-' + (++seq) }, message: 'OK' });
  if (url.startsWith('https://api.kick.com/public/v1/')) return ok(null, 204);
  if (url.includes('id.twitch.tv') || url.includes('api.twitch.tv')) throw new Error('twitch should not be called');
  throw new Error('unexpected ' + url);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('Kick: login, shared bot, own bot, webhooks, moderation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpk-'));
  const env = { PUBLIC_URL: 'http://127.0.0.1:0', DATA_DIR: dir, TWITCH_CLIENT_ID: 'x', TWITCH_CLIENT_SECRET: 'y', KICK_CLIENT_ID: 'kid', KICK_CLIENT_SECRET: 'ksec', ADMIN_LOGINS: 'kick:kickstreamer' };
  const { server, manager } = createServer(env, { fetch: fakeFetch });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const req = (method, p, { cookie, body, headers, raw } = {}) => new Promise((resolve, reject) => {
    const r = http.request(base + p, { method, headers: Object.assign({ cookie: cookie || '' }, body || raw ? { 'content-type': 'application/json' } : {}, headers || {}) }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: d, json: () => JSON.parse(d) }));
    });
    r.on('error', reject); if (raw) r.write(raw); else if (body) r.write(JSON.stringify(body)); r.end();
  });
  const H = { 'x-chatpilot': '1' };
  const webhook = async (type, payload, opts) => {
    const raw = JSON.stringify(payload);
    const id = 'msg' + Math.random(); const ts = new Date().toISOString();
    let sig = crypto.sign('sha256', Buffer.from(id + '.' + ts + '.' + raw), privateKey).toString('base64');
    if (opts && opts.forge) sig = Buffer.from('nope').toString('base64');
    const r = await req('POST', '/kick/webhook', { raw, headers: { 'kick-event-message-id': id, 'kick-event-message-timestamp': ts, 'kick-event-signature': sig, 'kick-event-type': type, 'kick-event-version': '1' } });
    await wait(40);
    return r;
  };
  const chatMsg = (user, text, badges, extra) => Object.assign({
    message_id: 'm' + Math.random(), broadcaster: { user_id: 5000, username: 'KickStreamer' },
    sender: { user_id: user === 'mod' ? 1 : 2, username: user, identity: { username_color: '#fff', badges: (badges || []).map((t) => ({ type: t, text: t })) } },
    content: text, created_at: new Date().toISOString(),
  }, extra || {});
  const sent = () => calls.filter((c) => c.url.endsWith('/public/v1/chat') && c.method === 'POST').map((c) => Object.assign(JSON.parse(c.body), { who: c.who }));

  assert.deepStrictEqual((await req('GET', '/api/platforms')).json(), { twitch: true, kick: true });
  // Login with Kick (PKCE)
  let r = await req('GET', '/auth/login?platform=kick');
  const loc = new URL(r.headers.location);
  assert.strictEqual(loc.host, 'id.kick.com');
  assert.strictEqual(loc.searchParams.get('code_challenge_method'), 'S256');
  assert.match(loc.searchParams.get('scope'), /events:subscribe/);
  r = await req('GET', '/auth/kick/callback?code=code_streamer&state=' + loc.searchParams.get('state'));
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  const me = (await req('GET', '/api/me', { cookie })).json();
  assert.strictEqual(me.platform, 'kick');
  assert.strictEqual(me.login, 'kickstreamer');
  assert.strictEqual(me.isAdmin, true);
  assert.strictEqual(me.bot.mode, 'shared');

  // Start: subscribes to webhooks
  r = await req('POST', '/api/bot', { cookie, body: { enabled: true }, headers: H });
  assert.strictEqual(r.status, 200, r.text);
  await wait(50);
  assert.ok(subs.find((s) => s.event === 'chat.message.sent'));
  assert.strictEqual(manager.get('kick:5000').state, 'connected');

  // Forged webhook is rejected
  assert.strictEqual((await webhook('chat.message.sent', chatMsg('viewer', '!hello'), { forge: true })).status, 401);
  // Real command → reply as the app's bot
  assert.strictEqual((await webhook('chat.message.sent', chatMsg('viewer', '!hello'))).status, 200);
  await wait(100);
  let out = sent();
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].type, 'bot');
  assert.match(out[0].content, /Hey viewer, welcome/);
  assert.strictEqual(out[0].who, 'kickstreamer'); // sent with the streamer's token, appears as the app's bot
  // The bot's own message echoed back by Kick is ignored, and teaches us the bot's name
  await webhook('chat.message.sent', chatMsg('ChatPilotKick', '!hello', [], { message_id: out[0].content && 'sent-' + (seq) }));
  await wait(500);
  assert.strictEqual(sent().length, 1);
  // Emotes are cleaned, !uptime uses Kick's channel API
  await webhook('chat.message.sent', chatMsg('viewer2', '!uptime [emote:1:KEKW]'));
  await wait(500);
  assert.match(sent().slice(-1)[0].content, /live for 10m/);
  // Follow alert (Kick only)
  const cfg = (await req('GET', '/api/config', { cookie })).json();
  cfg.events.follow.enabled = true;
  cfg.moderation.bannedWords = { enabled: true, words: ['spoiler'], action: 'timeout', duration: 600 };
  await req('PUT', '/api/config', { cookie, body: cfg, headers: H });
  await webhook('channel.followed', { broadcaster: { user_id: 5000 }, follower: { user_id: 9, username: 'NewFan' } });
  await wait(500);
  assert.match(sent().slice(-1)[0].content, /Thanks for the follow, NewFan/);
  // Gift bomb
  await webhook('channel.subscription.gifts', { broadcaster: { user_id: 5000 }, gifter: { username: 'Santa' }, giftees: [{ username: 'a' }, { username: 'b' }, { username: 'c' }] });
  await wait(500);
  assert.match(sent().slice(-1)[0].content, /Santa just gifted 3 subs/);
  // Moderation: timeout in minutes, with the streamer's token
  await webhook('chat.message.sent', chatMsg('troll', 'big spoiler'));
  await wait(100);
  const ban = calls.find((c) => c.url.endsWith('/moderation/bans'));
  assert.deepStrictEqual(JSON.parse(ban.body), { broadcaster_user_id: 5000, user_id: 2, reason: 'ChatPilot: that word is not allowed here', duration: 10 });
  assert.strictEqual(ban.who, 'kickstreamer');
  // Dashboard delete button
  r = await req('POST', '/api/mod', { cookie, body: { action: 'delete', msgId: 'abc', userId: '2' }, headers: H });
  assert.strictEqual(r.status, 200, r.text);
  assert.ok(calls.find((c) => c.url.endsWith('/chat/abc') && c.method === 'DELETE'));

  // Own bot account → messages sent as that user into the streamer's chat
  r = await req('GET', '/auth/bot?kind=own', { cookie });
  const l2 = new URL(r.headers.location);
  assert.strictEqual(l2.host, 'id.kick.com');
  await req('GET', '/auth/kick/callback?code=code_mybot&state=' + l2.searchParams.get('state'), { cookie });
  await wait(100);
  assert.strictEqual((await req('GET', '/api/me', { cookie })).json().bot.login, 'mykickbot');
  await webhook('chat.message.sent', chatMsg('viewer', '!lurk'));
  await wait(300);
  const last = sent().slice(-1)[0];
  assert.strictEqual(last.type, 'user');
  assert.strictEqual(last.broadcaster_user_id, 5000);
  assert.strictEqual(last.who, 'mykickbot');
  // Back to shared
  await req('POST', '/api/bot/use-shared', { cookie, headers: H });
  await wait(100);
  assert.strictEqual((await req('GET', '/api/me', { cookie })).json().bot.mode, 'shared');

  manager.stopAll();
  server.close();
});
