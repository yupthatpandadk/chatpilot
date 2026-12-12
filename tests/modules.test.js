const test = require('node:test');
const assert = require('node:assert');
const { BotEngine, defaultConfig, mergeConfig } = require('../web/js/bot.js');
const market = require('../server/marketplace.js');

class FakeWS {
  constructor() { this.sent = []; this.readyState = 0; FakeWS.last = this; setTimeout(() => { this.readyState = 1; this.onopen(); }, 0); }
  send(l) {
    this.sent.push(l);
    if (l.startsWith('NICK')) this.push(':tmi.twitch.tv 001 bot :hi');
    if (l.startsWith('JOIN')) { this.push(':bot!b@b JOIN #chan'); this.push('@mod=1;badges=moderator/1 :tmi.twitch.tv USERSTATE #chan'); this.push('@room-id=42 :tmi.twitch.tv ROOMSTATE #chan'); }
  }
  push(line) { setTimeout(() => this.onmessage({ data: line + '\r\n' }), 0); }
  close() { this.readyState = 3; this.onclose && this.onclose(); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
global.fetch = async (url) => {
  if (url.includes('validate')) return { ok: true, status: 200, json: async () => ({ client_id: 'c', login: 'bot', user_id: '7', scopes: [], expires_in: 9e6 }) };
  if (url.includes('/channels')) return { ok: true, status: 200, json: async () => ({ data: [{ game_name: 'Minecraft' }] }) };
  return { ok: true, status: 204, json: async () => null };
};

async function bot(mods) {
  const cfg = defaultConfig();
  cfg.account = { username: 'bot', token: 't', channel: 'chan' };
  cfg.general.useReplies = false;
  for (const [id, settings] of Object.entries(mods)) cfg.modules[id] = { enabled: true, settings };
  const e = new BotEngine(cfg, { WebSocketImpl: FakeWS });
  e.log = () => {};
  await e.start(); await wait(20);
  const ws = FakeWS.last;
  const said = () => ws.sent.filter((l) => l.includes('PRIVMSG')).map((l) => l.replace(/^.*PRIVMSG #chan :/, '').replace(' ͏', ''));
  const chat = async (u, t, badges) => { ws.push(`@badges=${badges || ''};display-name=${u};id=${Math.random()};user-id=${u} :${u}!u@u PRIVMSG #chan :${t}`); await wait(25); };
  return { e, ws, said, chat };
}

test('loyalty points: earn, check, give, leaderboard', async () => {
  const { e, chat, said } = await bot({ points: { perMessage: 5, messageCooldown: 0, currency: 'coins' } });
  await chat('ann', 'hello');
  await chat('ann', 'again');
  await chat('ben', 'hey');
  await chat('ann', '!give ben 3');
  await chat('ann', '!points');
  await wait(4000);
  const p = e._pointsApi();
  assert.strictEqual(p.get('ann'), 5 * 4 - 3); // commands earn points too
  assert.strictEqual(p.get('ben'), 5 + 3);
  assert.match(said().join('|'), /ann gave 3 coins to ben/);
  assert.match(said().join('|'), /You have 17 coins/);
  e.stop();
});

test('giveaway with keyword and draw', async () => {
  const { e, chat, said } = await bot({ giveaway: {} });
  await chat('mod', '!giveaway start !enter', 'moderator/1');
  await chat('a', '!enter'); await chat('b', '!enter'); await chat('b', '!enter');
  assert.strictEqual(Object.keys(e.config.moduleData.giveaway.current.entries).length, 2);
  await chat('mod', '!giveaway draw', 'moderator/1');
  await wait(2000);
  assert.match(said().join('|'), /Congratulations (a|b), you won the giveaway! \(2 entered\)/);
  e.stop();
});

test('poll voting and results', async () => {
  const { e, chat, said } = await bot({ polls: { duration: 0 } });
  await chat('mod', '!poll Best snack? | Pizza | Tacos', 'moderator/1');
  await chat('a', '2'); await chat('b', '2'); await chat('c', '1'); await chat('c', '2');
  await chat('mod', '!poll end', 'moderator/1');
  await wait(2000);
  assert.match(said().join('|'), /Tacos 100% \(3\)|Tacos 75%/);
  assert.match(said().join('|'), /3 votes/);
  e.stop();
});

test('mini-games need points and move them', async () => {
  const { e, chat, said } = await bot({ points: {}, games: { gambleChance: 100, cooldown: 0 } });
  e._pointsApi().add('ann', 100);
  await chat('ann', '!gamble 40');
  assert.strictEqual(e._pointsApi().get('ann'), 140 + 1); // +1 for chatting
  await chat('ann', '!duel ben 10');
  await chat('ben', '!accept');
  await wait(3000);
  assert.match(said().join('|'), /Duel cancelled|wins 10/);
  e.stop();
});

test('counters: mods change, viewers read', async () => {
  const { e, chat, said } = await bot({ counters: { names: 'deaths' } });
  await chat('mod', '!deaths +1', 'moderator/1');
  await chat('mod', '!deaths+', 'moderator/1');
  await chat('viewer', '!deaths +1');
  await wait(3500);
  assert.strictEqual(e.config.moduleData.counters.counts.deaths, 2);
  assert.deepStrictEqual(said().slice(-1), ['Deaths: 2']);
  e.stop();
});

test('auto-replies render variables', async () => {
  const { e, chat, said } = await bot({ autoreplies: {} });
  await chat('v', 'hey what game is this?');
  await wait(100);
  assert.match(said().join('|'), /We are playing Minecraft/);
  e.stop();
});

test('content packs install and uninstall cleanly', () => {
  const packs = market.loadPacks('/nonexistent');
  const cfg = mergeConfig(defaultConfig());
  const before = JSON.stringify(cfg);
  for (const p of packs) market.installPack(cfg, p);
  assert.ok(cfg.commands.find((c) => c.name === 'slap'));
  assert.ok(cfg.moderation.bannedWords.words.includes('buy followers'));
  assert.ok(cfg.modules.points.enabled);
  assert.match(cfg.events.raid.message, /RAID|Welcome in/);
  assert.strictEqual(market.installPack(cfg, packs[0]), 'Already installed');
  for (const p of packs.slice().reverse()) market.uninstallPack(cfg, p);
  const after = JSON.parse(JSON.stringify(cfg));
  const b = JSON.parse(before);
  assert.deepStrictEqual(after.commands.map((c) => c.name), b.commands.map((c) => c.name));
  assert.deepStrictEqual(after.timers.length, b.timers.length);
  assert.deepStrictEqual(after.moderation, b.moderation);
  assert.deepStrictEqual(after.events, b.events);
  assert.strictEqual(after.modules.points.enabled, false);
});
