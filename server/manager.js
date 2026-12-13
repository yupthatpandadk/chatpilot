// ChatPilot server – runs one bot engine per channel and streams its events to dashboards.
'use strict';
const { BotEngine, mergeConfig } = require('../web/js/bot.js');
const { Helix } = require('../web/js/helix.js');
const kick = require('./kick');

const CHAT_BUFFER = 150;
const LOG_BUFFER = 80;

class ChannelRuntime {
  constructor(manager, channel) {
    this.m = manager;
    this.id = channel.id;
    this.engine = null;
    this.state = 'disconnected';
    this.chat = [];
    this.logs = [];
    this.clients = new Set();
    this.stats = { messages: 0, chatters: 0, commands: 0, modActions: 0 };
  }

  get channel() { return this.m.store.getChannel(this.id); }

  push(type, data) {
    if (type === 'message' || type === 'usernotice') { this.chat.push({ type, data }); if (this.chat.length > CHAT_BUFFER) this.chat.shift(); }
    if (type === 'log') { this.logs.push(data); if (this.logs.length > LOG_BUFFER) this.logs.shift(); }
    const line = 'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n';
    for (const res of this.clients) res.write(line);
  }

  log(level, text) { this.push('log', { level, text, ts: Date.now() }); }

  snapshot() {
    return { state: this.state, stats: this.stats, chat: this.chat, logs: this.logs };
  }

  /** Bot account + API access for a Kick channel. */
  _kickAuth() {
    const m = this.m;
    if (!m.kick) throw new Error('Kick is not set up on this server (KICK_CLIENT_ID / KICK_CLIENT_SECRET).');
    const c = this.channel;
    const save = () => m.store.saveChannel(c);
    const f = m.kick.fetch;
    const streamerToken = () => m.kick.auth.getAccessToken(c.tokens, save);
    const own = c.ownBot && !c.ownBot.tokens.invalid ? c.ownBot : null;
    const send = async (text, replyTo) => {
      const body = own
        ? { type: 'user', broadcaster_user_id: Number(c.kickId), content: text }
        : { type: 'bot', content: text }; // the Kick app's own bot account, posting in the streamer's chat
      if (replyTo && !String(replyTo).startsWith('self-')) body.reply_to_message_id = replyTo;
      const token = own ? await m.kick.auth.getAccessToken(own.tokens, save) : await streamerToken();
      return kick.kickRequest(f, token, 'POST', '/chat', null, body);
    };
    const chat = new kick.KickChat({
      channelSlug: c.login, broadcasterId: c.kickId, send,
      ensureSubscriptions: async () => kick.ensureSubscriptions(f, await streamerToken()),
      botName: own ? own.login : (m.store.kickBotName || m.kick.botName || 'chatpilot'),
    });
    chat.on('state', (st) => { if (st === 'connected') this.kickChat = chat; });
    this.kickChat = chat;
    return {
      botLogin: chat.username, chat,
      helix: new kick.KickApi(streamerToken, f), moderatorId: c.kickId, broadcasterId: c.kickId,
    };
  }

  _botAccount() {
    const ch = this.channel;
    if (ch.ownBot && !ch.ownBot.tokens.invalid) return { kind: 'own', rec: ch.ownBot, save: () => this.m.store.saveChannel(ch) };
    const shared = this.m.store.getShared();
    if (shared && !shared.tokens.invalid) return { kind: 'shared', rec: shared, save: () => this.m.store.saveShared(shared) };
    return null;
  }

  async start() {
    const ch = this.channel;
    this.stop(true);
    const engine = new BotEngine(mergeConfig(Object.assign({}, ch.config, { account: { channel: ch.login } })), {
      save: (cfg) => { const c = this.channel; c.config = stripAccount(cfg); this.m.store.saveChannel(c); },
      WebSocketImpl: this.m.WebSocketImpl,
      platform: ch.platform || 'twitch',
      auth: async () => {
        if (this.channel.platform === 'kick') return this._kickAuth();
        const bot = this._botAccount();
        if (!bot) throw new Error(ch.ownBot ? 'Your bot account needs to be connected again.' : 'The shared bot is not set up yet. Ask the admin to connect it.');
        const auth = this.m.auth;
        const c = this.channel;
        const broadcasterToken = () => auth.getAccessToken(c.tokens, () => this.m.store.saveChannel(c));
        return {
          botLogin: bot.rec.login,
          getBotToken: () => auth.getAccessToken(bot.rec.tokens, bot.save),
          // Moderation and stream info use the broadcaster's own token, so the bot doesn't need to be a mod.
          helix: new Helix(broadcasterToken, auth.clientId, () => auth.getAccessToken(c.tokens, () => this.m.store.saveChannel(c), true)),
          moderatorId: c.id,
          broadcasterId: c.id,
        };
      },
    });
    this.engine = engine;
    const fwd = (evt) => engine.on(evt, (d) => this.push(evt, d));
    ['message', 'usernotice', 'clearmsg', 'clearchat', 'log'].forEach(fwd);
    engine.on('moderated', (e) => this.push('moderated', { id: e.msg.id, action: e.action }));
    engine.on('state', (s, d) => { this.state = s; this.push('state', { state: s, detail: d }); });
    engine.on('stats', (s) => {
      this.stats = { messages: s.messages, chatters: s.chatters.size, commands: s.commands, modActions: s.modActions };
      if (!this._statsT) this._statsT = setTimeout(() => { this._statsT = null; this.push('stats', this.stats); }, 1000);
    });
    engine.on('configChanged', (cfg) => this.push('config', stripAccount(cfg)));
    try {
      await engine.start();
    } catch (e) {
      this.engine = null;
      this.state = 'error';
      this.log('error', e.message);
      this.push('state', { state: 'error', detail: e.message });
      throw e;
    }
  }

  stop(silent) {
    if (this.engine) { this.engine.stop(silent); this.engine = null; }
    this.state = 'disconnected';
    if (!silent) this.push('state', { state: 'disconnected' });
  }

  setConfig(cfg) {
    if (this.engine) this.engine.setConfig(Object.assign({}, cfg, { account: { channel: this.channel.login } }));
  }
}

function stripAccount(cfg) {
  const c = Object.assign({}, cfg);
  delete c.account;
  return c;
}

class BotManager {
  constructor({ store, auth, WebSocketImpl, kick: kickDeps }) {
    this.store = store;
    this.auth = auth;
    this.kick = kickDeps || null; // { auth, fetch, botName }
    this.WebSocketImpl = WebSocketImpl;
    this.runtimes = new Map();
  }

  get(id) {
    id = String(id);
    if (!this.runtimes.has(id)) this.runtimes.set(id, new ChannelRuntime(this, this.store.getChannel(id)));
    return this.runtimes.get(id);
  }

  async setEnabled(id, enabled) {
    const ch = this.store.getChannel(id);
    ch.enabled = !!enabled;
    this.store.saveChannel(ch);
    const rt = this.get(id);
    if (enabled) await rt.start();
    else { rt.stop(); rt.log('info', 'Bot left the channel.'); }
  }

  async restart(id) {
    const ch = this.store.getChannel(id);
    if (ch && ch.enabled) await this.get(id).start().catch(() => {});
  }

  /** Start every enabled channel, a few at a time (Twitch limits logins to ~20 per 10 seconds). */
  async startAll() {
    const list = this.store.allChannels().filter((c) => c.enabled);
    for (let i = 0; i < list.length; i++) {
      this.get(list[i].id).start().catch((e) => console.error('[' + list[i].login + ']', e.message));
      if (i % 10 === 9) await new Promise((r) => setTimeout(r, 6000));
    }
    return list.length;
  }

  /** Restart channels that use the shared bot (after the shared bot account changes). */
  async restartShared() {
    for (const c of this.store.allChannels()) if (c.enabled && !c.ownBot && c.platform !== 'kick') await this.restart(c.id);
  }

  stopAll() { for (const rt of this.runtimes.values()) rt.stop(true); }
}

module.exports = { BotManager, stripAccount };
