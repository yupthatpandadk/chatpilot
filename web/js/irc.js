/*
 * ChatPilot – Twitch chat connection (IRC over WebSocket).
 * Works in browsers, Electron, Capacitor and Node 22+ (global WebSocket).
 */
(function (root) {
  'use strict';

  const IRC_URL = 'wss://irc-ws.chat.twitch.tv:443';

  class Emitter {
    constructor() { this._handlers = {}; }
    on(evt, fn) { (this._handlers[evt] = this._handlers[evt] || []).push(fn); return this; }
    off(evt, fn) { this._handlers[evt] = (this._handlers[evt] || []).filter((h) => h !== fn); return this; }
    emit(evt, ...args) {
      for (const fn of (this._handlers[evt] || []).slice()) {
        try { fn(...args); } catch (e) { console.error('[ChatPilot] handler error', evt, e); }
      }
    }
  }

  function unescapeTag(v) {
    return v.replace(/\\(.)/g, (m, c) => ({ s: ' ', ':': ';', '\\': '\\', r: '\r', n: '\n' }[c] || c));
  }

  function parseTags(raw) {
    const tags = {};
    for (const part of raw.split(';')) {
      const eq = part.indexOf('=');
      if (eq === -1) tags[part] = true;
      else tags[part.slice(0, eq)] = unescapeTag(part.slice(eq + 1));
    }
    return tags;
  }

  function parseBadges(raw) {
    const out = {};
    if (!raw || raw === true) return out;
    for (const b of raw.split(',')) {
      const [k, v] = b.split('/');
      if (k) out[k] = v || '1';
    }
    return out;
  }

  /** Parse one IRC line into {tags, prefix, command, params}. */
  function parseLine(line) {
    const msg = { raw: line, tags: {}, prefix: null, command: null, params: [] };
    let pos = 0;
    if (line[0] === '@') {
      const sp = line.indexOf(' ');
      msg.tags = parseTags(line.slice(1, sp));
      pos = sp + 1;
    }
    while (line[pos] === ' ') pos++;
    if (line[pos] === ':') {
      const sp = line.indexOf(' ', pos);
      msg.prefix = line.slice(pos + 1, sp);
      pos = sp + 1;
    }
    while (line[pos] === ' ') pos++;
    let sp = line.indexOf(' ', pos);
    if (sp === -1) { msg.command = line.slice(pos); return msg; }
    msg.command = line.slice(pos, sp);
    pos = sp + 1;
    while (pos < line.length) {
      while (line[pos] === ' ') pos++;
      if (line[pos] === ':') { msg.params.push(line.slice(pos + 1)); break; }
      sp = line.indexOf(' ', pos);
      if (sp === -1) { msg.params.push(line.slice(pos)); break; }
      msg.params.push(line.slice(pos, sp));
      pos = sp + 1;
    }
    return msg;
  }

  function nickFromPrefix(prefix) {
    if (!prefix) return '';
    const i = prefix.indexOf('!');
    return i === -1 ? prefix : prefix.slice(0, i);
  }

  /** Turn a PRIVMSG into a friendly chat message object. */
  function toChatMessage(m) {
    const t = m.tags;
    const badges = parseBadges(t.badges);
    let text = m.params[1] || '';
    let isAction = false;
    if (text.startsWith('\u0001ACTION ') && text.endsWith('\u0001')) {
      text = text.slice(8, -1);
      isAction = true;
    }
    const login = nickFromPrefix(m.prefix);
    return {
      id: t.id || '',
      channel: (m.params[0] || '').replace(/^#/, ''),
      roomId: t['room-id'] || '',
      userId: t['user-id'] || '',
      login,
      displayName: t['display-name'] || login,
      color: t.color || '',
      badges,
      isBroadcaster: 'broadcaster' in badges,
      isMod: t.mod === '1' || 'moderator' in badges,
      isVip: 'vip' in badges || t.vip === '1',
      isSub: t.subscriber === '1' || 'subscriber' in badges || 'founder' in badges,
      firstMsg: t['first-msg'] === '1',
      bits: parseInt(t.bits || '0', 10) || 0,
      emotes: t.emotes && t.emotes !== true ? t.emotes : '',
      text,
      isAction,
      ts: parseInt(t['tmi-sent-ts'] || Date.now(), 10),
      self: false,
    };
  }

  class TwitchChat extends Emitter {
    /**
     * @param {object} opts {username, token, channel, WebSocketImpl}
     *   Leave token empty to connect anonymously (read-only).
     */
    constructor(opts) {
      super();
      this.username = (opts.username || '').toLowerCase().trim();
      this.token = (opts.token || '').replace(/^oauth:/i, '').trim();
      this.channel = (opts.channel || '').toLowerCase().replace(/^#/, '').trim();
      this.WS = opts.WebSocketImpl || root.WebSocket;
      this.ws = null;
      this.state = 'disconnected';
      this.roomId = '';
      this.isModHere = false;
      this.getToken = opts.getToken || null; // async () => token, called on every (re)connect
      this.anonymous = !this.token && !this.getToken;
      this._queue = [];
      this._lastSend = 0;
      this._lastText = '';
      this._alt = false;
      this._retry = 0;
      this._wantOpen = false;
      this._lastRx = 0;
      this._watchdog = null;
      this._sendTimer = null;
    }

    _setState(s, detail) {
      this.state = s;
      this.emit('state', s, detail);
    }

    connect() {
      this._wantOpen = true;
      this._open();
    }

    _open() {
      if (!this.channel) { this._setState('error', 'No channel set'); return; }
      this._setState('connecting');
      let ws;
      try { ws = new this.WS(IRC_URL); } catch (e) { this._scheduleReconnect(); return; }
      this.ws = ws;
      ws.onopen = () => {
        this._lastRx = Date.now();
        ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
        if (this.anonymous) {
          ws.send('NICK justinfan' + Math.floor(10000 + Math.random() * 80000));
          return;
        }
        Promise.resolve(this.getToken ? this.getToken() : this.token).then((tok) => {
          if (this.ws !== ws || ws.readyState !== 1) return;
          ws.send('PASS oauth:' + String(tok || '').replace(/^oauth:/i, ''));
          ws.send('NICK ' + this.username);
        }).catch((e) => {
          this.emit('notice', { id: 'token', text: 'Could not get bot login: ' + e.message });
          ws.close();
        });
      };
      ws.onmessage = (ev) => {
        this._lastRx = Date.now();
        const data = typeof ev.data === 'string' ? ev.data : String(ev.data);
        for (const line of data.split('\r\n')) if (line) this._handle(parseLine(line));
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        clearInterval(this._watchdog);
        if (this._wantOpen) this._scheduleReconnect();
        else this._setState('disconnected');
      };
      ws.onerror = () => { /* onclose follows */ };
      clearInterval(this._watchdog);
      this._watchdog = setInterval(() => {
        // Twitch PINGs roughly every 5 minutes; if silent for 7, the socket is dead.
        if (this.ws && Date.now() - this._lastRx > 7 * 60 * 1000) this.ws.close();
      }, 30 * 1000);
    }

    _scheduleReconnect() {
      const delay = Math.min(30000, 1000 * Math.pow(2, this._retry++));
      this._setState('reconnecting', Math.round(delay / 1000));
      setTimeout(() => { if (this._wantOpen && !this.ws) this._open(); }, delay);
    }

    disconnect() {
      this._wantOpen = false;
      clearInterval(this._watchdog);
      clearTimeout(this._sendTimer);
      this._queue = [];
      if (this.ws) { const ws = this.ws; this.ws = null; try { ws.close(); } catch (e) { /* ignore */ } }
      this._setState('disconnected');
    }

    _raw(line) {
      if (this.ws && this.ws.readyState === 1) this.ws.send(line);
    }

    _handle(m) {
      this.emit('raw', m);
      switch (m.command) {
        case 'PING':
          this._raw('PONG :' + (m.params[0] || 'tmi.twitch.tv'));
          break;
        case '001':
          this._retry = 0;
          this._raw('JOIN #' + this.channel);
          break;
        case 'JOIN':
          if (nickFromPrefix(m.prefix).startsWith(this.anonymous ? 'justinfan' : this.username)) {
            this._setState('connected');
          }
          break;
        case 'ROOMSTATE':
          if (m.tags['room-id']) this.roomId = m.tags['room-id'];
          this.emit('roomstate', m.tags);
          break;
        case 'USERSTATE': {
          const badges = parseBadges(m.tags.badges);
          this.isModHere = m.tags.mod === '1' || 'broadcaster' in badges || 'moderator' in badges;
          this.selfColor = m.tags.color || '';
          this.selfBadges = badges;
          break;
        }
        case 'PRIVMSG':
          this.emit('message', toChatMessage(m));
          break;
        case 'USERNOTICE':
          this.emit('usernotice', {
            type: m.tags['msg-id'] || '',
            login: m.tags.login || '',
            displayName: m.tags['display-name'] || m.tags.login || '',
            systemMsg: m.tags['system-msg'] || '',
            text: m.params[1] || '',
            tags: m.tags,
          });
          break;
        case 'NOTICE': {
          const text = m.params[1] || '';
          if (/authentication failed|improperly formatted auth|invalid nick/i.test(text)) {
            this._wantOpen = false;
            this.emit('authError', text);
            this._setState('error', text);
            if (this.ws) this.ws.close();
          }
          this.emit('notice', { id: m.tags['msg-id'] || '', text });
          break;
        }
        case 'CLEARCHAT':
          this.emit('clearchat', { login: m.params[1] || '', duration: m.tags['ban-duration'] || '' });
          break;
        case 'CLEARMSG':
          this.emit('clearmsg', { id: m.tags['target-msg-id'] || '' });
          break;
        case 'RECONNECT':
          if (this.ws) this.ws.close();
          break;
        default:
          break;
      }
    }

    /** Queue a chat message (respects Twitch rate limits). */
    say(text, replyTo) {
      if (this.anonymous) { this.emit('notice', { id: 'anon', text: 'Read-only: log in to send messages.' }); return; }
      text = String(text || '').replace(/[\r\n]+/g, ' ').trim();
      if (!text) return;
      for (const chunk of splitText(text, 490)) this._queue.push({ text: chunk, replyTo });
      this._pump();
    }

    _pump() {
      clearTimeout(this._sendTimer);
      if (!this._queue.length) return;
      if (!this.ws || this.ws.readyState !== 1 || this.state !== 'connected') {
        this._sendTimer = setTimeout(() => this._pump(), 1000);
        return;
      }
      // Non-mods: 20 msgs / 30s. Mods/broadcaster: 100 / 30s.
      const gap = this.isModHere ? 350 : 1600;
      const wait = this._lastSend + gap - Date.now();
      if (wait > 0) { this._sendTimer = setTimeout(() => this._pump(), wait); return; }
      const item = this._queue.shift();
      let text = item.text;
      // Twitch drops identical consecutive messages from non-mods within 30s.
      if (text === this._lastText) { this._alt = !this._alt; if (this._alt) text += ' ͏'; }
      this._lastText = item.text;
      const prefix = item.replyTo ? '@reply-parent-msg-id=' + item.replyTo + ' ' : '';
      this._raw(prefix + 'PRIVMSG #' + this.channel + ' :' + text);
      this._lastSend = Date.now();
      this.emit('message', {
        id: 'self-' + this._lastSend, channel: this.channel, login: this.username,
        displayName: this.username, color: this.selfColor || '', badges: this.selfBadges || {},
        text: item.text, isAction: false, ts: this._lastSend, self: true,
        isMod: this.isModHere, isBroadcaster: this.username === this.channel,
      });
      if (this._queue.length) this._sendTimer = setTimeout(() => this._pump(), gap);
    }
  }

  function splitText(text, max) {
    const out = [];
    while (text.length > max) {
      let cut = text.lastIndexOf(' ', max);
      if (cut < max / 2) cut = max;
      out.push(text.slice(0, cut));
      text = text.slice(cut).trim();
    }
    if (text) out.push(text);
    return out;
  }

  const api = { TwitchChat, Emitter, parseLine, parseTags, parseBadges, toChatMessage };
  root.ChatPilotIRC = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
