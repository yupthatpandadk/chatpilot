// ChatPilot server – Kick support (https://docs.kick.com).
//
// Kick has no chat socket for bots. Instead:
//   • reading chat: Kick POSTs events (chat messages, follows, subs…) to our webhook, signed with Kick's key;
//   • sending chat: POST /public/v1/chat, either as the app's bot account (type "bot") or as a user account;
//   • moderation:  /public/v1/moderation/bans and DELETE /public/v1/chat/{id}, using the streamer's token.
'use strict';
const crypto = require('crypto');
const { Emitter } = require('../web/js/irc.js');

const API = 'https://api.kick.com/public/v1';
const STREAMER_SCOPES = ['user:read', 'channel:read', 'chat:write', 'events:subscribe', 'moderation:ban', 'moderation:chat_message:manage'];
const BOT_SCOPES = ['user:read', 'chat:write'];
const EVENTS = ['chat.message.sent', 'channel.followed', 'channel.subscription.new', 'channel.subscription.renewal', 'channel.subscription.gifts', 'kicks.gifted'];

// ---------------------------------------------------------------- OAuth 2.1 + PKCE
class KickAuth {
  constructor({ clientId, clientSecret, redirectUri, fetchImpl }) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.redirectUri = redirectUri;
    this.fetch = fetchImpl || fetch;
    this._refreshing = new Map();
  }

  static pkce() {
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    return { verifier, challenge };
  }

  authorizeUrl(scopes, state, challenge) {
    return 'https://id.kick.com/oauth/authorize?' + new URLSearchParams({
      response_type: 'code', client_id: this.clientId, redirect_uri: this.redirectUri,
      scope: scopes.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256',
    }).toString();
  }

  async _token(params) {
    const res = await this.fetch('https://id.kick.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(Object.assign({ client_id: this.clientId, client_secret: this.clientSecret }, params)).toString(),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.access_token) throw new Error('Kick token error ' + res.status + ': ' + (d.error || d.message || 'unknown'));
    return { access_token: d.access_token, refresh_token: d.refresh_token, scopes: String(d.scope || '').split(' '), expires_at: Date.now() + (parseInt(d.expires_in, 10) || 3600) * 1000 };
  }

  exchangeCode(code, verifier) {
    return this._token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: this.redirectUri });
  }

  async getAccessToken(rec, save, force) {
    if (!rec || !rec.access_token) throw new Error('Not connected to Kick');
    if (!force && rec.expires_at - Date.now() > 5 * 60 * 1000) return rec.access_token;
    if (this._refreshing.has(rec.refresh_token)) return this._refreshing.get(rec.refresh_token);
    const p = (async () => {
      try {
        Object.assign(rec, await this._token({ grant_type: 'refresh_token', refresh_token: rec.refresh_token }), { invalid: false });
        if (save) save();
        return rec.access_token;
      } catch (e) {
        rec.invalid = true;
        if (save) save();
        throw new Error('Kick login expired or was revoked. Log in again. (' + e.message + ')');
      }
    })();
    this._refreshing.set(rec.refresh_token, p);
    try { return await p; } finally { this._refreshing.delete(rec.refresh_token); }
  }
}

// ---------------------------------------------------------------- REST helper
async function kickRequest(fetchImpl, token, method, path, query, body) {
  const qs = query ? '?' + new URLSearchParams(query).toString() : '';
  const res = await fetchImpl(API + path + qs, {
    method,
    headers: Object.assign({ Authorization: 'Bearer ' + token, Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const d = await res.json().catch(() => null);
  if (!res.ok) throw new Error('Kick API ' + res.status + ': ' + ((d && (d.message || d.error)) || 'request failed'));
  return d;
}

/** The logged-in user + their channel. */
async function whoAmI(fetchImpl, token) {
  const u = await kickRequest(fetchImpl, token, 'GET', '/users');
  const user = u && u.data && u.data[0];
  if (!user) throw new Error('Could not read Kick user');
  let slug = '';
  try {
    const c = await kickRequest(fetchImpl, token, 'GET', '/channels', { broadcaster_user_id: user.user_id });
    slug = (c && c.data && c.data[0] && c.data[0].slug) || '';
  } catch (e) { /* not fatal */ }
  return { id: String(user.user_id), name: user.name, slug: slug || String(user.name || '').toLowerCase(), avatar: user.profile_picture || '' };
}

/**
 * Same method names the bot engine uses on Twitch's Helix client, so commands, moderation
 * and !uptime work unchanged on Kick.
 */
class KickApi {
  constructor(getToken, fetchImpl, broadcasterId) {
    this.getToken = getToken;
    this.fetch = fetchImpl || fetch;
    this.broadcasterId = broadcasterId;
  }
  async _req(method, path, query, body) { return kickRequest(this.fetch, await this.getToken(), method, path, query, body); }
  deleteMessage(_b, _m, messageId) { return this._req('DELETE', '/chat/' + encodeURIComponent(messageId)); }
  /** durationSeconds: 0/undefined = permanent ban. Kick counts timeouts in minutes (1–10080). */
  ban(broadcasterId, _m, userId, durationSeconds, reason) {
    const body = { broadcaster_user_id: Number(broadcasterId), user_id: Number(userId), reason: reason || '' };
    if (durationSeconds) body.duration = Math.max(1, Math.min(10080, Math.ceil(durationSeconds / 60)));
    return this._req('POST', '/moderation/bans', null, body);
  }
  async _channel(id) {
    const d = await this._req('GET', '/channels', { broadcaster_user_id: id });
    return (d && d.data && d.data[0]) || null;
  }
  async getStream(id) {
    const c = await this._channel(id);
    return c && c.stream && c.stream.is_live ? { started_at: c.stream.start_time } : null;
  }
  async getChannel(id) {
    const c = await this._channel(id);
    return c ? { game_name: (c.category && c.category.name) || '' } : null;
  }
  async getUser(slug) {
    const d = await this._req('GET', '/channels', { slug });
    const c = d && d.data && d.data[0];
    return c ? { id: String(c.broadcaster_user_id), login: c.slug } : null;
  }
  async shoutout() { /* Kick has no shout-out API; the bot's chat message is the shout-out. */ }
}

// ---------------------------------------------------------------- chat (webhook in, REST out)
function cleanEmotes(text) { return String(text || '').replace(/\[emote:\d+:([^\]]+)\]/g, '$1'); }

class KickChat extends Emitter {
  /**
   * @param opts { channelSlug, broadcasterId, send(text, replyTo) → Promise<{message_id}>, ensureSubscriptions() → Promise, botName }
   */
  constructor(opts) {
    super();
    this.opts = opts;
    this.channel = opts.channelSlug;
    this.username = (opts.botName || 'bot').toLowerCase();
    this.state = 'disconnected';
    this.anonymous = false;
    this.isModHere = true; // Kick's API rate limits don't depend on mod status
    this._sent = new Set();
    this._queue = [];
    this._busy = false;
    this._seen = new Set();
  }

  _setState(s, d) { this.state = s; this.emit('state', s, d); }

  connect() {
    this._wantOpen = true;
    this._setState('connecting');
    const attempt = () => this.opts.ensureSubscriptions().then(() => {
      if (!this._wantOpen) return;
      this._retry = 0;
      this._setState('connected');
      // Kick drops subscriptions after a day of failed deliveries, so re-check now and then.
      clearInterval(this._keep);
      this._keep = setInterval(() => this.opts.ensureSubscriptions().catch((e) => this.emit('notice', { id: 'sub', text: e.message })), 30 * 60000);
    }).catch((e) => {
      if (!this._wantOpen) return;
      this.emit('notice', { id: 'sub', text: 'Could not subscribe to Kick chat: ' + e.message });
      const delay = Math.min(300, 10 * Math.pow(2, this._retry = (this._retry || 0) + 1));
      this._setState('reconnecting', delay);
      this._timer = setTimeout(attempt, delay * 1000);
    });
    attempt();
  }

  disconnect() {
    this._wantOpen = false;
    clearInterval(this._keep);
    clearTimeout(this._timer);
    this._queue = [];
    this._setState('disconnected');
  }

  say(text, replyTo) {
    text = String(text || '').replace(/[\r\n]+/g, ' ').trim();
    if (!text) return;
    while (text.length > 500) { this._queue.push({ text: text.slice(0, 500) }); text = text.slice(500); }
    this._queue.push({ text, replyTo });
    this._pump();
  }

  async _pump() {
    if (this._busy) return;
    this._busy = true;
    while (this._queue.length && this._wantOpen) {
      const item = this._queue.shift();
      try {
        const r = await this.opts.send(item.text, item.replyTo);
        const id = r && r.data && r.data.message_id;
        if (id) this._sent.add(id);
        this.emit('message', {
          id: id || 'self-' + Date.now(), channel: this.channel, login: this.username, displayName: this.username,
          color: '', badges: {}, text: item.text, isAction: false, ts: Date.now(), self: true, isMod: true,
        });
      } catch (e) {
        this.emit('notice', { id: 'send', text: 'Kick refused the message: ' + e.message });
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    this._busy = false;
  }

  /** Called by the webhook route with a verified event. */
  receive(type, p, messageId) {
    if (this.state !== 'connected') return;
    if (messageId) {
      if (this._seen.has(messageId)) return; // Kick may deliver an event twice
      this._seen.add(messageId);
      if (this._seen.size > 2000) this._seen = new Set(Array.from(this._seen).slice(-1000));
    }
    const user = (u) => (u && !u.is_anonymous ? (u.username || 'someone') : 'Anonymous');
    switch (type) {
      case 'chat.message.sent': {
        if (this._sent.has(p.message_id)) {
          // Our own message coming back: learn the bot's name, don't react to it.
          this._sent.delete(p.message_id);
          if (p.sender && p.sender.username) this.username = p.sender.username.toLowerCase();
          return;
        }
        const s = p.sender || {};
        if (s.username && s.username.toLowerCase() === this.username) return;
        const badges = {};
        for (const b of ((s.identity || {}).badges || [])) badges[b.type] = String(b.count || 1);
        const isBroadcaster = 'broadcaster' in badges || (p.broadcaster && s.user_id === p.broadcaster.user_id);
        this.emit('message', {
          id: p.message_id, channel: this.channel, userId: String(s.user_id || ''),
          login: String(s.username || '').toLowerCase(), displayName: s.username || '?',
          color: (s.identity || {}).username_color || '', badges,
          isBroadcaster, isMod: 'moderator' in badges, isVip: 'vip' in badges || 'og' in badges,
          isSub: 'subscriber' in badges || 'founder' in badges || 'sub_gifter' in badges,
          firstMsg: false, bits: 0, text: cleanEmotes(p.content), isAction: false,
          ts: Date.parse(p.created_at) || Date.now(), self: false, platform: 'kick',
        });
        break;
      }
      case 'channel.followed':
        this.emit('usernotice', { type: 'follow', displayName: user(p.follower), login: user(p.follower).toLowerCase(), systemMsg: user(p.follower) + ' followed!', tags: {} });
        break;
      case 'channel.subscription.new':
        this.emit('usernotice', { type: 'sub', displayName: user(p.subscriber), systemMsg: user(p.subscriber) + ' subscribed!', tags: {} });
        break;
      case 'channel.subscription.renewal':
        this.emit('usernotice', { type: 'resub', displayName: user(p.subscriber), systemMsg: user(p.subscriber) + ' resubscribed (' + p.duration + ' months)!', tags: { 'msg-param-cumulative-months': String(p.duration || '?') } });
        break;
      case 'channel.subscription.gifts': {
        const giftees = p.giftees || [];
        const gifter = user(p.gifter);
        if (giftees.length === 1) {
          this.emit('usernotice', { type: 'subgift', displayName: gifter, systemMsg: gifter + ' gifted a sub to ' + user(giftees[0]), tags: { 'msg-param-recipient-display-name': user(giftees[0]) } });
        } else {
          this.emit('usernotice', { type: 'submysterygift', displayName: gifter, systemMsg: gifter + ' gifted ' + giftees.length + ' subs!', tags: { 'msg-param-mass-gift-count': String(giftees.length) } });
        }
        break;
      }
      case 'kicks.gifted': {
        const amount = (p.gift && p.gift.amount) || p.amount || 0;
        const who = user(p.sender || p.gifter);
        this.emit('usernotice', { type: 'kicks', displayName: who, systemMsg: who + ' sent ' + amount + ' Kicks!', tags: { amount: String(amount) } });
        break;
      }
      default:
        break;
    }
  }
}

// ---------------------------------------------------------------- webhook verification
class KickWebhookVerifier {
  constructor(fetchImpl) { this.fetch = fetchImpl || fetch; this.key = null; this.keyAt = 0; }

  async publicKey(force) {
    if (this.key && !force && Date.now() - this.keyAt < 6 * 3600 * 1000) return this.key;
    const res = await this.fetch(API + '/public-key');
    const d = await res.json();
    const pem = d && d.data && d.data.public_key;
    if (!pem) throw new Error('Kick public key missing');
    this.key = crypto.createPublicKey(pem);
    this.keyAt = Date.now();
    return this.key;
  }

  async verify(headers, rawBody) {
    const id = headers['kick-event-message-id'];
    const ts = headers['kick-event-message-timestamp'];
    const sig = headers['kick-event-signature'];
    if (!id || !ts || !sig) return false;
    const data = Buffer.from(id + '.' + ts + '.' + rawBody);
    const check = (key) => crypto.verify('sha256', data, key, Buffer.from(sig, 'base64'));
    try {
      if (check(await this.publicKey())) return true;
      return check(await this.publicKey(true)); // the key may have been rotated
    } catch (e) { return false; }
  }
}

/** Make sure the streamer's channel sends us the events we need. */
async function ensureSubscriptions(fetchImpl, token) {
  const have = await kickRequest(fetchImpl, token, 'GET', '/events/subscriptions');
  const names = new Set(((have && have.data) || []).filter((s) => s.method === 'webhook').map((s) => s.event));
  const missing = EVENTS.filter((e) => !names.has(e));
  if (missing.length) {
    await kickRequest(fetchImpl, token, 'POST', '/events/subscriptions', null, {
      method: 'webhook', events: missing.map((name) => ({ name, version: 1 })),
    });
  }
}

module.exports = {
  KickAuth, KickApi, KickChat, KickWebhookVerifier, kickRequest, whoAmI, ensureSubscriptions,
  STREAMER_SCOPES, BOT_SCOPES, EVENTS, cleanEmotes,
};
