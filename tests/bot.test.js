const test = require('node:test');
const assert = require('node:assert');
const { parseLine, toChatMessage } = require('../web/js/irc.js');
const { BotEngine, defaultConfig } = require('../web/js/bot.js');

// Fake Twitch: a WebSocket that records what the bot sends and lets tests push lines.
class FakeWS {
  constructor() { this.sent = []; this.readyState = 0; FakeWS.last = this; setTimeout(() => { this.readyState = 1; this.onopen(); }, 0); }
  send(l) {
    this.sent.push(l);
    if (l.startsWith('NICK')) this.push(':tmi.twitch.tv 001 bot :Welcome');
    if (l.startsWith('JOIN')) {
      this.push(':bot!bot@bot.tmi.twitch.tv JOIN #chan');
      this.push('@badges=moderator/1;mod=1 :tmi.twitch.tv USERSTATE #chan');
      this.push('@room-id=42 :tmi.twitch.tv ROOMSTATE #chan');
    }
  }
  push(line) { setTimeout(() => this.onmessage({ data: line + '\r\n' }), 0); }
  close() { this.readyState = 3; this.onclose && this.onclose(); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const privmsg = (user, text, extra) => `@badges=${extra || ''};display-name=${user};id=msg-${Math.random()};user-id=u-${user};tmi-sent-ts=1 :${user}!${user}@${user}.tmi.twitch.tv PRIVMSG #chan :${text}`;

let apiCalls = [];
global.fetch = async (url, opts) => {
  apiCalls.push({ url, method: (opts && opts.method) || 'GET', body: opts && opts.body });
  if (url.includes('oauth2/validate')) return { ok: true, status: 200, json: async () => ({ client_id: 'cid', login: 'bot', user_id: '7', scopes: ['chat:read', 'chat:edit', 'moderator:manage:banned_users', 'moderator:manage:chat_messages', 'moderator:manage:announcements', 'moderator:manage:shoutouts'], expires_in: 5000000 }) };
  if (url.includes('/streams')) return { ok: true, status: 200, json: async () => ({ data: [{ started_at: new Date(Date.now() - 3723000).toISOString() }] }) };
  return { ok: true, status: 204, json: async () => null };
};

async function startBot(mod) {
  const cfg = defaultConfig();
  cfg.account = { username: 'bot', token: 'abc', clientId: '', channel: 'chan' };
  if (mod) mod(cfg);
  const engine = new BotEngine(cfg, { WebSocketImpl: FakeWS });
  await engine.start();
  await wait(20);
  const ws = FakeWS.last;
  const said = () => ws.sent.filter((l) => l.includes('PRIVMSG')).map((l) => l.replace(/^.*PRIVMSG #chan :/, ''));
  return { engine, ws, said, chat: async (u, t, b) => { ws.push(privmsg(u, t, b)); await wait(20); } };
}

test('parses tags, prefix and trailing text', () => {
  const m = parseLine('@badge-info=;badges=broadcaster/1;color=#FF0000;display-name=Chris;id=abc;mod=0;user-id=1 :chris!chris@chris.tmi.twitch.tv PRIVMSG #chris :hello there\\s world');
  assert.strictEqual(m.command, 'PRIVMSG');
  assert.deepStrictEqual(m.params, ['#chris', 'hello there\\s world']);
  const c = toChatMessage(m);
  assert.strictEqual(c.displayName, 'Chris');
  assert.ok(c.isBroadcaster);
  assert.strictEqual(c.text, 'hello there\\s world');
});

test('connects, authenticates and joins', async () => {
  const { engine, ws } = await startBot();
  assert.ok(ws.sent.includes('PASS oauth:abc'));
  assert.ok(ws.sent.includes('JOIN #chan'));
  assert.strictEqual(engine.chat.state, 'connected');
  assert.strictEqual(engine.broadcasterId, '42');
  engine.stop();
});

test('custom command with variables and counter', async () => {
  const { engine, chat, said } = await startBot();
  await chat('viewer', '!hug friend');
  await wait(50);
  assert.match(said()[0], /viewer gives friend a big hug! That is hug #1/);
  engine.stop();
});

test('cooldown blocks repeat for viewers but not mods', async () => {
  const { engine, chat, said } = await startBot((c) => { c.commands[1].cooldown = 30; });
  await chat('a', '!socials');
  await chat('b', '!socials');
  await chat('m', '!socials', 'moderator/1');
  await wait(3500); // rate limiter spaces messages
  assert.strictEqual(said().length, 2);
  engine.stop();
});

test('mods can add commands from chat; viewers cannot', async () => {
  const { engine, chat } = await startBot();
  await chat('viewer', '!addcom !nope hi');
  await chat('m', '!addcom !discord Join us at example', 'moderator/1');
  assert.ok(!engine.config.commands.find((c) => c.name === 'nope'));
  assert.ok(engine.config.commands.find((c) => c.name === 'discord' && c.response === 'Join us at example') || engine.config.commands.find((c) => c.aliases.includes('discord')));
  engine.stop();
});

test('banned word deletes via Helix API', async () => {
  apiCalls = [];
  const { engine, chat } = await startBot((c) => { c.moderation.bannedWords = { enabled: true, words: ['badword'], action: 'delete', duration: 10 }; });
  await chat('troll', 'you are a BadWord!');
  await chat('fine', 'badwords is a different word');
  const dels = apiCalls.filter((c) => c.method === 'DELETE');
  assert.strictEqual(dels.length, 1);
  assert.match(dels[0].url, /broadcaster_id=42&moderator_id=7/);
  engine.stop();
});

test('link filter times out, permit allows one link', async () => {
  apiCalls = [];
  const { engine, chat } = await startBot((c) => { c.moderation.links.enabled = true; c.moderation.links.action = 'timeout'; });
  await chat('spam', 'buy followers at cheap-views.com');
  await chat('m', '!permit pal', 'moderator/1');
  await chat('pal', 'look https://example.org/x');
  await chat('clipper', 'https://clips.twitch.tv/abc');
  const bans = apiCalls.filter((c) => c.url.includes('moderation/bans'));
  assert.strictEqual(bans.length, 1);
  assert.match(bans[0].body, /"duration":10/);
  engine.stop();
});

test('uptime built-in uses Helix stream info', async () => {
  const { engine, chat, said } = await startBot();
  await chat('v', '!uptime');
  await wait(50);
  assert.match(said().join('|'), /live for 1h 2m/);
  engine.stop();
});

test('sub and raid alerts', async () => {
  const { engine, ws, said } = await startBot();
  ws.push('@display-name=Kat;login=kat;msg-id=sub;system-msg=Kat\\ssubscribed :tmi.twitch.tv USERNOTICE #chan');
  ws.push('@display-name=Big;login=big;msg-id=raid;msg-param-displayName=Big;msg-param-viewerCount=55 :tmi.twitch.tv USERNOTICE #chan');
  await wait(1800);
  assert.match(said().join('|'), /Thank you for subscribing, Kat/);
  assert.match(said().join('|'), /Welcome Big and their 55 raiders/);
  engine.stop();
});

test('answers PING', async () => {
  const { engine, ws } = await startBot();
  ws.push('PING :tmi.twitch.tv');
  await wait(20);
  assert.ok(ws.sent.includes('PONG :tmi.twitch.tv'));
  engine.stop();
});
