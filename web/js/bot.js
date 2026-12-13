/*
 * ChatPilot – bot engine: commands, timers, moderation, event messages, quotes.
 * Platform-independent: the UI (or headless runner) supplies config + a save callback.
 */
(function (root) {
  'use strict';

  const IRC = root.ChatPilotIRC || (typeof require === 'function' ? require('./irc.js') : null);
  const HX = root.ChatPilotHelix || (typeof require === 'function' ? require('./helix.js') : null);
  const MODS = root.ChatPilotModules || (typeof require === 'function' ? require('./modules.js') : null);

  const LEVELS = { everyone: 0, subscriber: 1, vip: 2, moderator: 3, broadcaster: 4 };

  function uid() { return Math.random().toString(36).slice(2, 10); }

  function defaultConfig() {
    return {
      version: 1,
      account: { username: '', token: '', clientId: '', channel: '' },
      general: { prefix: '!', useReplies: true, joinMessage: '' },
      commands: [
        { id: uid(), name: 'hello', aliases: ['hi'], response: 'Hey {user}, welcome to the stream! 👋', permission: 'everyone', cooldown: 5, userCooldown: 0, enabled: true, uses: 0 },
        { id: uid(), name: 'socials', aliases: ['discord'], response: 'Follow me everywhere: (edit this in the Commands tab)', permission: 'everyone', cooldown: 30, userCooldown: 0, enabled: true, uses: 0 },
        { id: uid(), name: 'hug', aliases: [], response: '{user} gives {touser} a big hug! That is hug #{count} 🤗', permission: 'everyone', cooldown: 5, userCooldown: 30, enabled: true, uses: 0 },
        { id: uid(), name: 'lurk', aliases: [], response: '{user} is now lurking. Enjoy! 👀', permission: 'everyone', cooldown: 0, userCooldown: 60, enabled: true, uses: 0 },
      ],
      builtins: {
        commands: true, manage: true, quotes: true, roll: true, eightball: true,
        uptime: true, shoutout: true, permit: true, game: true,
      },
      timers: [
        { id: uid(), name: 'Socials', message: 'Enjoying the stream? Hit follow so you never miss one! 💜', interval: 20, minLines: 5, enabled: false },
      ],
      moderation: {
        enabled: true,
        exemptLevel: 'vip',
        warn: true,
        bannedWords: { enabled: false, words: [], action: 'delete', duration: 600 },
        links: { enabled: false, allowed: ['clips.twitch.tv', 'twitch.tv'], action: 'delete', duration: 10, permitSeconds: 60, allowLevel: 'subscriber' },
        caps: { enabled: false, minLength: 15, percent: 70, action: 'delete', duration: 10 },
        length: { enabled: false, max: 350, action: 'delete', duration: 10 },
        symbols: { enabled: false, percent: 60, minLength: 10, action: 'delete', duration: 10 },
      },
      events: {
        sub: { enabled: true, message: 'Thank you for subscribing, {user}! 💜' },
        resub: { enabled: true, message: 'Welcome back {user}! {months} months, wow! 💜' },
        subgift: { enabled: true, message: '{user} gifted a sub to {recipient}! Thank you! 🎁' },
        giftbomb: { enabled: true, message: '{user} just gifted {amount} subs to the community! 🎉' },
        raid: { enabled: true, message: 'Incoming raid! Welcome {user} and their {viewers} raiders! 🚀' },
        bits: { enabled: true, message: 'Thanks for the {amount} bits, {user}! ✨' },
        firstChat: { enabled: false, message: 'Welcome to chat for the first time, {user}! 👋' },
        follow: { enabled: false, message: 'Thanks for the follow, {user}! 💜' },
      },
      quotes: [],
      modules: {},     // Marketplace modules: { id: { enabled, settings } }
      moduleData: {},  // data the modules keep (points balances, counters…)
      packs: [],       // installed Marketplace content packs (ids)
    };
  }

  /** Fill in any keys missing from an older/partial config. */
  function mergeConfig(cfg) {
    const base = defaultConfig();
    if (!cfg || typeof cfg !== 'object') return base;
    const out = Object.assign({}, base, cfg);
    for (const k of ['account', 'general', 'builtins', 'moderation', 'events']) {
      out[k] = Object.assign({}, base[k], cfg[k] || {});
    }
    for (const k of Object.keys(base.moderation)) {
      if (base.moderation[k] && typeof base.moderation[k] === 'object' && !Array.isArray(base.moderation[k])) {
        out.moderation[k] = Object.assign({}, base.moderation[k], (cfg.moderation || {})[k] || {});
      }
    }
    for (const k of Object.keys(base.events)) {
      out.events[k] = Object.assign({}, base.events[k], (cfg.events || {})[k] || {});
    }
    for (const k of ['commands', 'timers', 'quotes', 'packs']) if (!Array.isArray(out[k])) out[k] = base[k];
    for (const k of ['modules', 'moduleData']) if (!out[k] || typeof out[k] !== 'object' || Array.isArray(out[k])) out[k] = {};
    return out;
  }

  function userLevel(msg) {
    if (msg.isBroadcaster) return 4;
    if (msg.isMod) return 3;
    if (msg.isVip) return 2;
    if (msg.isSub) return 1;
    return 0;
  }

  function formatDuration(ms) {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const parts = [];
    if (h) parts.push(h + 'h');
    parts.push(m + 'm');
    if (!h) parts.push((s % 60) + 's');
    return parts.join(' ');
  }

  const EIGHT_BALL = [
    'It is certain.', 'Without a doubt.', 'You may rely on it.', 'Yes, definitely.',
    'Most likely.', 'Outlook good.', 'Signs point to yes.', 'Reply hazy, try again.',
    'Ask again later.', 'Better not tell you now.', 'Cannot predict now.',
    "Don't count on it.", 'My reply is no.', 'My sources say no.', 'Very doubtful.',
  ];

  const URL_RE = /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:com|net|org|tv|gg|io|co|me|ly|be|xyz|info|app|dev|link|live|shop|ru|de|uk|us|ca|fr|es|it|nl|pl|br|jp|cn|tk|ml|ga|cf|gq)(?:\/[^\s]*)?)/i;

  class BotEngine extends IRC.Emitter {
    /**
     * @param {object} config  bot configuration (see defaultConfig)
     * @param {object} opts    { save(config), WebSocketImpl }
     */
    constructor(config, opts) {
      super();
      this.config = mergeConfig(config);
      this.opts = opts || {};
      this.chat = null;
      this.helix = null;
      this.self = null; // {user_id, login, client_id, scopes}
      this.broadcasterId = '';
      this.running = false;
      this._cooldowns = {};
      this._permits = {};
      this._timerState = {};
      this._timerTick = null;
      this._linesSinceTimer = 0;
      this._saveTimer = null;
      this.stats = { messages: 0, chatters: new Set(), commands: 0, modActions: 0, startedAt: 0 };
    }

    log(level, text) { this.emit('log', { level, text, ts: Date.now() }); }

    /** Link to a channel on the platform this bot runs on (Twitch or Kick). */
    channelUrl(login) { return (this.opts.platform === 'kick' ? 'https://kick.com/' : 'https://twitch.tv/') + login; }

    setConfig(cfg) {
      this.config = mergeConfig(cfg);
    }

    _save() {
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => { if (this.opts.save) this.opts.save(this.config); }, 500);
    }

    async start() {
      const a = this.config.account;
      if (!a.channel) throw new Error('Set the channel to join first (Settings).');
      this.stop(true);
      this.self = null;
      this.helix = null;
      let chatOpts;
      if (this.opts.auth) {
        // Server mode: the server supplies the bot account and the broadcaster's API access.
        const auth = await this.opts.auth();
        this.self = { login: auth.botLogin, user_id: auth.moderatorId };
        this.helix = auth.helix || null;
        this.broadcasterId = auth.broadcasterId || '';
        chatOpts = { username: auth.botLogin, getToken: auth.getBotToken, channel: a.channel, chat: auth.chat };
      } else {
        if (a.token) {
          try {
            const info = await HX.validateToken(a.token);
            this.self = info;
            if (!a.username || a.username.toLowerCase() !== info.login) a.username = info.login;
            this.helix = new HX.Helix(a.token, info.client_id);
            const missing = HX.SCOPES.filter((s) => !(info.scopes || []).includes(s));
            if (missing.length) this.log('warn', 'Token is missing scopes: ' + missing.join(', ') + '. Some moderation features will not work.');
            const days = Math.floor((info.expires_in || 0) / 86400);
            if (info.expires_in && days < 7) this.log('warn', 'Your login expires in ' + (days || 'less than 1') + ' day(s). Log in again soon.');
          } catch (e) {
            this.log('error', e.message);
            throw e;
          }
        } else {
          this.log('warn', 'No login set: connecting read-only. The bot will not reply.');
        }
        chatOpts = { username: a.username, token: a.token, channel: a.channel };
      }

      this.stats = { messages: 0, chatters: new Set(), commands: 0, modActions: 0, startedAt: Date.now() };
      this.emit('stats', this.stats);
      // Other platforms (Kick) hand us a ready-made chat object with the same events.
      const chat = chatOpts.chat || new IRC.TwitchChat(Object.assign(chatOpts, { WebSocketImpl: this.opts.WebSocketImpl }));
      this.chat = chat;
      this.running = true;
      chat.on('state', (s, d) => {
        this.emit('state', s, d);
        if (s === 'connected') {
          this.log('info', 'Joined #' + a.channel + (chat.anonymous ? ' (read-only)' : ' as ' + chat.username));
          if (this.config.general.joinMessage && !this._joined) chat.say(this.config.general.joinMessage);
          this._joined = true;
        } else if (s === 'reconnecting') {
          this.log('warn', 'Connection lost, reconnecting in ' + d + 's…');
        }
      });
      chat.on('authError', (t) => this.log('error', 'Twitch rejected the login: ' + t + ' Log in again in Settings.'));
      chat.on('notice', (n) => this.log('info', 'Twitch: ' + n.text));
      chat.on('roomstate', (tags) => {
        if (tags['room-id']) this.broadcasterId = tags['room-id'];
        if (this.opts.auth && !this._modTip) {
          this._modTip = setTimeout(() => {
            if (this.chat === chat && !chat.isModHere) this.log('warn', 'Tip: type /mod ' + chat.username + ' in your chat so the bot can reply faster.');
          }, 3000);
        }
      });
      chat.on('message', (m) => this._onMessage(m));
      chat.on('usernotice', (n) => this._onUserNotice(n));
      chat.on('clearchat', (c) => this.emit('clearchat', c));
      chat.on('clearmsg', (c) => this.emit('clearmsg', c));
      this._joined = false;
      chat.connect();
      this._timerTick = setInterval(() => this._tickTimers(), 10000);
      for (const t of this.config.timers) this._timerState[t.id] = { last: Date.now(), lines: 0 };
    }

    stop(silent) {
      clearInterval(this._timerTick);
      clearTimeout(this._modTip);
      this._modTip = null;
      if (this.chat) { this.chat.disconnect(); this.chat = null; }
      if (this.running && !silent) this.log('info', 'Bot stopped.');
      this.running = false;
      this.emit('state', 'disconnected');
    }

    say(text, replyTo) { if (this.chat) this.chat.say(text, replyTo); }

    // ---------- message handling ----------

    async _onMessage(m) {
      this.emit('message', m);
      if (m.self) return;
      this.stats.messages++;
      this.stats.chatters.add(m.login);
      this.emit('stats', this.stats);
      for (const id in this._timerState) this._timerState[id].lines++;

      if (this.self && m.login === this.self.login) return; // ignore our own echoes

      if (await this._moderate(m)) return;

      for (const mod of this._activeModules()) {
        if (!mod.onMessage) continue;
        try { await mod.onMessage(this._ctx(mod), m); } catch (e) { this.log('error', mod.name + ': ' + e.message); }
      }

      if (m.firstMsg && this.config.events.firstChat.enabled) {
        this.say(this._fill(this.config.events.firstChat.message, { user: m.displayName }));
      }
      if (m.bits && this.config.events.bits.enabled) {
        this.say(this._fill(this.config.events.bits.message, { user: m.displayName, amount: m.bits }));
      }

      const prefix = this.config.general.prefix || '!';
      if (m.text.startsWith(prefix)) await this._handleCommand(m, prefix);
    }

    _fill(tpl, vars) {
      return String(tpl || '').replace(/\{(\w+)\}/g, (all, k) => (k in vars ? vars[k] : all));
    }

    async _handleCommand(m, prefix) {
      const parts = m.text.slice(prefix.length).trim().split(/\s+/);
      const name = (parts.shift() || '').toLowerCase();
      if (!name) return;
      const args = parts;
      const lvl = userLevel(m);
      const b = this.config.builtins;
      const reply = (text) => this.say(text, this.config.general.useReplies ? m.id : undefined);

      // Custom commands first, so users can override built-ins.
      const cmd = this.config.commands.find((c) => c.enabled && (c.name.toLowerCase() === name || (c.aliases || []).map((x) => x.toLowerCase()).includes(name)));
      if (cmd) {
        if (lvl < (LEVELS[cmd.permission] || 0)) return;
        if (!this._checkCooldown('cmd:' + cmd.id, cmd.cooldown, m, cmd.userCooldown, lvl)) return;
        cmd.uses = (cmd.uses || 0) + 1;
        this._save();
        this.stats.commands++;
        this.emit('stats', this.stats);
        const text = await this._render(cmd.response, m, args, cmd);
        if (text) this.say(text);
        return;
      }

      for (const mod of this._activeModules()) {
        if (!mod.onCommand) continue;
        try {
          if (await mod.onCommand(this._ctx(mod), name, args, m)) { this.stats.commands++; this.emit('stats', this.stats); return; }
        } catch (e) { this.log('error', mod.name + ': ' + e.message); }
      }

      const isMod = lvl >= 3;
      switch (name) {
        case 'commands':
          if (!b.commands || !this._checkCooldown('b:commands', 15, m)) return;
          reply('Commands: ' + this.config.commands.filter((c) => c.enabled && c.permission === 'everyone').map((c) => prefix + c.name).join(', '));
          break;
        case 'addcom': case 'editcom': {
          if (!b.manage || !isMod) return;
          const cname = (args.shift() || '').replace(new RegExp('^' + escapeRe(prefix)), '').toLowerCase();
          const resp = args.join(' ');
          if (!cname || !resp) { reply('Usage: ' + prefix + name + ' ' + prefix + 'name response text'); return; }
          const existing = this.config.commands.find((c) => c.name.toLowerCase() === cname);
          if (name === 'addcom' && existing) { reply(prefix + cname + ' already exists. Use ' + prefix + 'editcom.'); return; }
          if (name === 'editcom' && !existing) { reply(prefix + cname + ' does not exist.'); return; }
          if (existing) existing.response = resp;
          else this.config.commands.push({ id: uid(), name: cname, aliases: [], response: resp, permission: 'everyone', cooldown: 5, userCooldown: 0, enabled: true, uses: 0 });
          this._save();
          this.emit('configChanged', this.config);
          reply((existing ? 'Updated ' : 'Added ') + prefix + cname);
          break;
        }
        case 'delcom': {
          if (!b.manage || !isMod) return;
          const cname = (args[0] || '').replace(new RegExp('^' + escapeRe(prefix)), '').toLowerCase();
          const i = this.config.commands.findIndex((c) => c.name.toLowerCase() === cname);
          if (i === -1) { reply(prefix + cname + ' does not exist.'); return; }
          this.config.commands.splice(i, 1);
          this._save();
          this.emit('configChanged', this.config);
          reply('Deleted ' + prefix + cname);
          break;
        }
        case 'quote': {
          if (!b.quotes || !this._checkCooldown('b:quote', 5, m)) return;
          const q = this.config.quotes;
          if (!q.length) { reply('No quotes yet. Mods and VIPs can add one with ' + prefix + 'addquote'); return; }
          let idx = parseInt(args[0], 10);
          if (!(idx >= 1 && idx <= q.length)) idx = 1 + Math.floor(Math.random() * q.length);
          const it = q[idx - 1];
          this.say('Quote #' + idx + ': "' + it.text + '"' + (it.game ? ' [' + it.game + ']' : '') + ' (' + it.date + ')');
          break;
        }
        case 'addquote': {
          if (!b.quotes || lvl < 2) return;
          const text = args.join(' ').replace(/^"|"$/g, '');
          if (!text) { reply('Usage: ' + prefix + 'addquote text'); return; }
          let game = '';
          try { if (this.helix && this.broadcasterId) { const ch = await this.helix.getChannel(this.broadcasterId); game = (ch && ch.game_name) || ''; } } catch (e) { /* ignore */ }
          this.config.quotes.push({ id: uid(), text, by: m.displayName, game, date: new Date().toISOString().slice(0, 10) });
          this._save();
          this.emit('configChanged', this.config);
          reply('Added quote #' + this.config.quotes.length);
          break;
        }
        case 'delquote': {
          if (!b.quotes || !isMod) return;
          const idx = parseInt(args[0], 10);
          if (!(idx >= 1 && idx <= this.config.quotes.length)) { reply('Usage: ' + prefix + 'delquote number'); return; }
          this.config.quotes.splice(idx - 1, 1);
          this._save();
          this.emit('configChanged', this.config);
          reply('Deleted quote #' + idx);
          break;
        }
        case 'roll': case 'dice': {
          if (!b.roll || !this._checkCooldown('b:roll', 3, m)) return;
          const sides = Math.max(2, Math.min(1000000, parseInt(args[0], 10) || 6));
          reply('🎲 ' + m.displayName + ' rolled a ' + (1 + Math.floor(Math.random() * sides)) + ' (d' + sides + ')');
          break;
        }
        case '8ball': {
          if (!b.eightball || !this._checkCooldown('b:8ball', 3, m)) return;
          if (!args.length) { reply('Ask me a question!'); return; }
          reply('🎱 ' + EIGHT_BALL[Math.floor(Math.random() * EIGHT_BALL.length)]);
          break;
        }
        case 'uptime': {
          if (!b.uptime || !this._checkCooldown('b:uptime', 10, m)) return;
          reply(await this._uptimeText());
          break;
        }
        case 'game': {
          if (!b.game || !this._checkCooldown('b:game', 10, m)) return;
          if (!this.helix || !this.broadcasterId) return;
          try {
            const ch = await this.helix.getChannel(this.broadcasterId);
            reply(ch && ch.game_name ? 'Currently playing: ' + ch.game_name : 'No category set.');
          } catch (e) { this.log('warn', e.message); }
          break;
        }
        case 'so': case 'shoutout': {
          if (!b.shoutout || !isMod) return;
          const target = (args[0] || '').replace(/^@/, '').toLowerCase();
          if (!target) { reply('Usage: ' + prefix + 'so username'); return; }
          let extra = '';
          if (this.helix) {
            try {
              const u = await this.helix.getUser(target);
              if (u) {
                const ch = await this.helix.getChannel(u.id);
                if (ch && ch.game_name) extra = ' They were last playing ' + ch.game_name + '.';
                if (this.self && this.broadcasterId) this.helix.shoutout(this.broadcasterId, u.id, this.self.user_id).catch(() => {});
              }
            } catch (e) { /* ignore */ }
          }
          this.say('📣 Go show some love to @' + target + ' at ' + this.channelUrl(target) + ' !' + extra);
          break;
        }
        case 'permit': {
          if (!b.permit || !isMod) return;
          const target = (args[0] || '').replace(/^@/, '').toLowerCase();
          if (!target) return;
          const secs = this.config.moderation.links.permitSeconds || 60;
          this._permits[target] = Date.now() + secs * 1000;
          this.say('@' + target + ' you may post one link in the next ' + secs + ' seconds.');
          break;
        }
        default:
          break;
      }
    }

    _checkCooldown(key, globalSecs, m, userSecs, lvl) {
      if ((lvl !== undefined ? lvl : userLevel(m)) >= 3) return true; // mods skip cooldowns
      const now = Date.now();
      if (globalSecs && this._cooldowns[key] && now < this._cooldowns[key]) return false;
      const ukey = key + ':' + m.login;
      if (userSecs && this._cooldowns[ukey] && now < this._cooldowns[ukey]) return false;
      if (globalSecs) this._cooldowns[key] = now + globalSecs * 1000;
      if (userSecs) this._cooldowns[ukey] = now + userSecs * 1000;
      return true;
    }

    async _uptimeText() {
      if (!this.helix || !this.broadcasterId) return 'Uptime is unavailable (log in first).';
      try {
        const s = await this.helix.getStream(this.broadcasterId);
        if (!s) return this.config.account.channel + ' is offline.';
        return this.config.account.channel + ' has been live for ' + formatDuration(Date.now() - new Date(s.started_at).getTime()) + '.';
      } catch (e) {
        this.log('warn', e.message);
        return 'Could not get uptime right now.';
      }
    }

    /** Render a custom command response with variables. */
    async _render(tpl, m, args, cmd) {
      let out = String(tpl || '');
      if (out.includes('{uptime}')) out = out.split('{uptime}').join(await this._uptimeText());
      if (out.includes('{game}')) {
        let game = '';
        try { if (this.helix && this.broadcasterId) { const ch = await this.helix.getChannel(this.broadcasterId); game = (ch && ch.game_name) || ''; } } catch (e) { /* ignore */ }
        out = out.split('{game}').join(game || 'nothing');
      }
      return out.replace(/\{(\w+)(?::([^}]*))?\}/g, (all, key, arg) => {
        switch (key) {
          case 'user': return m.displayName;
          case 'touser': return (args[0] || m.displayName).replace(/^@/, '');
          case 'args': return args.join(' ');
          case 'channel': return this.config.account.channel;
          case 'count': return String(cmd ? cmd.uses : 0);
          case 'random': {
            const mm = /^(-?\d+)-(-?\d+)$/.exec(arg || '1-100');
            if (!mm) return all;
            const lo = parseInt(mm[1], 10); const hi = parseInt(mm[2], 10);
            return String(lo + Math.floor(Math.random() * (hi - lo + 1)));
          }
          case 'pick': {
            const opts = String(arg || '').split('|').filter(Boolean);
            return opts.length ? opts[Math.floor(Math.random() * opts.length)] : '';
          }
          case 'randomchatter': {
            const list = Array.from(this.stats.chatters);
            return list.length ? list[Math.floor(Math.random() * list.length)] : m.displayName;
          }
          default: {
            const a = /^arg(\d)$/.exec(key);
            if (a) return args[parseInt(a[1], 10) - 1] || '';
            return all;
          }
        }
      });
    }

    // ---------- Marketplace modules ----------

    _activeModules() {
      if (!MODS) return [];
      const conf = this.config.modules || {};
      return MODS.MODULES.filter((x) => conf[x.id] && conf[x.id].enabled);
    }

    _pointsApi() {
      const conf = (this.config.modules || {}).points || {};
      const settings = Object.assign({}, MODS ? MODS.byId('points').defaults : {}, conf.settings || {});
      const md = this.config.moduleData;
      const d = md.points = md.points || {};
      d.balances = d.balances || {};
      d.names = d.names || {};
      return {
        enabled: !!conf.enabled,
        currency: settings.currency || 'points',
        get: (login) => d.balances[String(login).toLowerCase()] || 0,
        add: (login, n, silent) => {
          login = String(login).toLowerCase();
          d.balances[login] = Math.max(0, Math.round((d.balances[login] || 0) + n));
          if (!silent) this._save();
          return d.balances[login];
        },
        top: (n) => Object.entries(d.balances).sort((a, b) => b[1] - a[1]).slice(0, n)
          .map(([login, p]) => ({ login, name: d.names[login] || login, points: p })),
      };
    }

    _ctx(mod) {
      const conf = this.config.modules[mod.id] || {};
      const md = this.config.moduleData;
      const data = md[mod.id] = md[mod.id] || {};
      return {
        settings: Object.assign({}, mod.defaults, conf.settings || {}),
        data,
        prefix: this.config.general.prefix || '!',
        save: () => this._save(),
        say: (t) => this.say(t),
        reply: (m, t) => this.say(t, this.config.general.useReplies ? m.id : undefined),
        level: (m) => userLevel(m),
        isMod: (m) => userLevel(m) >= 3,
        fill: (t, v) => this._fill(t, v),
        render: (t, m) => this._render(t, m, [], null),
        cooldown: (key, secs, m, perUser) => this._checkCooldown('mod:' + mod.id + ':' + key, perUser ? 0 : secs, m, perUser ? secs : 0),
        points: this._pointsApi(),
        platform: this.opts.platform || 'twitch',
        channelUrl: (login) => this.channelUrl(login),
      };
    }

    // ---------- moderation ----------

    async _moderate(m) {
      const mod = this.config.moderation;
      if (!mod.enabled) return false;
      const lvl = userLevel(m);
      if (lvl >= 3 || lvl >= (LEVELS[mod.exemptLevel] !== undefined ? LEVELS[mod.exemptLevel] : 3)) return false;
      const text = m.text;
      const lower = text.toLowerCase();

      if (mod.bannedWords.enabled && mod.bannedWords.words.length) {
        for (const w of mod.bannedWords.words) {
          const word = String(w).trim().toLowerCase();
          if (!word) continue;
          const hit = word.startsWith('/') && word.endsWith('/') && word.length > 2
            ? safeRegex(word.slice(1, -1)).test(text)
            : new RegExp('(^|\\W)' + escapeRe(word) + '($|\\W)', 'i').test(lower);
          if (hit) return this._punish(m, mod.bannedWords, 'that word is not allowed here');
        }
      }

      if (mod.links.enabled && lvl < (LEVELS[mod.links.allowLevel] !== undefined ? LEVELS[mod.links.allowLevel] : 99)) {
        const match = URL_RE.exec(text);
        if (match) {
          const host = match[1].replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
          const allowed = (mod.links.allowed || []).some((d) => {
            d = String(d).trim().toLowerCase();
            return d && (host === d || host.endsWith('.' + d));
          });
          if (!allowed) {
            if (this._permits[m.login] && Date.now() < this._permits[m.login]) {
              delete this._permits[m.login];
            } else {
              return this._punish(m, mod.links, 'please ask a mod before posting links');
            }
          }
        }
      }

      if (mod.caps.enabled && text.length >= mod.caps.minLength) {
        const letters = text.replace(/[^a-zA-Z]/g, '');
        const caps = text.replace(/[^A-Z]/g, '');
        if (letters.length >= mod.caps.minLength && (caps.length / letters.length) * 100 >= mod.caps.percent) {
          return this._punish(m, mod.caps, 'please don\'t shout (too many caps)');
        }
      }

      if (mod.symbols.enabled && text.length >= mod.symbols.minLength) {
        const sym = text.replace(/[\p{L}\p{N}\s]/gu, '');
        if ((sym.length / text.length) * 100 >= mod.symbols.percent) {
          return this._punish(m, mod.symbols, 'too many symbols');
        }
      }

      if (mod.length.enabled && text.length > mod.length.max) {
        return this._punish(m, mod.length, 'that message is too long');
      }
      return false;
    }

    async _punish(m, rule, reason) {
      const action = rule.action || 'delete';
      this.stats.modActions++;
      this.emit('stats', this.stats);
      this.log('mod', action + ' ' + m.login + ': ' + reason + ' — "' + m.text.slice(0, 80) + '"');
      this.emit('moderated', { msg: m, action, reason });
      if (!this.helix || !this.self || !this.broadcasterId) {
        this.log('warn', 'Cannot moderate: log in with a moderator account first.');
        return true;
      }
      try {
        if (action === 'delete') {
          await this.helix.deleteMessage(this.broadcasterId, this.self.user_id, m.id);
        } else if (action === 'timeout') {
          await this.helix.ban(this.broadcasterId, this.self.user_id, m.userId, rule.duration || 10, 'ChatPilot: ' + reason);
        } else if (action === 'ban') {
          await this.helix.ban(this.broadcasterId, this.self.user_id, m.userId, 0, 'ChatPilot: ' + reason);
        }
        if (this.config.moderation.warn && action !== 'ban') this.say('@' + m.displayName + ' ' + reason + '.');
      } catch (e) {
        this.log('error', 'Moderation failed: ' + e.message + ' (is the bot a moderator in this channel?)');
      }
      return true;
    }

    // ---------- events (subs, raids…) ----------

    _onUserNotice(n) {
      this.emit('usernotice', n);
      const ev = this.config.events;
      const t = n.tags;
      const user = n.displayName;
      let rule = null; let vars = { user };
      switch (n.type) {
        case 'sub': rule = ev.sub; break;
        case 'resub': rule = ev.resub; vars.months = t['msg-param-cumulative-months'] || '?'; break;
        case 'subgift':
          // Skip individual gifts that are part of a gift bomb.
          if (t['msg-param-community-gift-id']) return;
          rule = ev.subgift; vars.recipient = t['msg-param-recipient-display-name'] || t['msg-param-recipient-user-name'] || 'someone';
          break;
        case 'submysterygift': rule = ev.giftbomb; vars.amount = t['msg-param-mass-gift-count'] || '?'; break;
        case 'follow': rule = ev.follow; break;
        case 'kicks': rule = ev.bits; vars.amount = t.amount || '?'; break;
        case 'raid': rule = ev.raid; vars.user = t['msg-param-displayName'] || user; vars.viewers = t['msg-param-viewerCount'] || '?'; break;
        default: return;
      }
      this.log('event', n.systemMsg || (n.type + ' from ' + user));
      if (rule && rule.enabled && rule.message) this.say(this._fill(rule.message, vars));
    }

    // ---------- timers ----------

    _tickTimers() {
      if (!this.chat || this.chat.state !== 'connected' || this.chat.anonymous) return;
      for (const mod of this._activeModules()) {
        if (mod.onTick) { try { mod.onTick(this._ctx(mod)); } catch (e) { this.log('error', mod.name + ': ' + e.message); } }
      }
      const now = Date.now();
      for (const t of this.config.timers) {
        if (!t.enabled || !t.message) continue;
        const st = this._timerState[t.id] || (this._timerState[t.id] = { last: now, lines: 0 });
        if (now - st.last >= Math.max(1, t.interval) * 60000 && st.lines >= (t.minLines || 0)) {
          st.last = now;
          st.lines = 0;
          this.say(this._fill(t.message, { channel: this.config.account.channel }));
          this.log('info', 'Timer "' + (t.name || 'timer') + '" posted.');
        }
      }
    }
  }

  function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function safeRegex(src) { try { return new RegExp(src, 'i'); } catch (e) { return /$^/; } }

  const api = { BotEngine, defaultConfig, mergeConfig, userLevel, LEVELS, uid };
  root.ChatPilotBot = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
