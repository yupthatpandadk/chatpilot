/*
 * ChatPilot – small Twitch Helix API client (moderation, stream info).
 */
(function (root) {
  'use strict';

  const SCOPES = [
    'chat:read',
    'chat:edit',
    'moderator:manage:banned_users',
    'moderator:manage:chat_messages',
    'moderator:manage:announcements',
    'moderator:manage:shoutouts',
  ];

  /** Check a token. Resolves to {client_id, login, user_id, scopes, expires_in} or throws. */
  async function validateToken(token) {
    token = String(token || '').replace(/^oauth:/i, '').trim();
    const res = await fetch('https://id.twitch.tv/oauth2/validate', {
      headers: { Authorization: 'OAuth ' + token },
    });
    if (!res.ok) throw new Error('Token is invalid or expired (' + res.status + ')');
    return res.json();
  }

  /** Build the Twitch login URL (implicit grant flow). */
  function authorizeUrl(clientId, redirectUri, state) {
    const p = new URLSearchParams({
      response_type: 'token',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: SCOPES.join(' '),
      force_verify: 'true',
      state: state || '',
    });
    return 'https://id.twitch.tv/oauth2/authorize?' + p.toString();
  }

  class Helix {
    /**
     * @param token     a token string, or an async function returning one (lets a server refresh tokens)
     * @param clientId  the Twitch app Client ID the token belongs to
     * @param onUnauthorized optional async function called once on HTTP 401 before retrying
     */
    constructor(token, clientId, onUnauthorized) {
      this.token = typeof token === 'function' ? token : String(token || '').replace(/^oauth:/i, '').trim();
      this.clientId = clientId;
      this.onUnauthorized = onUnauthorized || null;
    }

    async request(method, path, query, body, retried) {
      const qs = query ? '?' + new URLSearchParams(query).toString() : '';
      const token = typeof this.token === 'function' ? await this.token() : this.token;
      const res = await fetch('https://api.twitch.tv/helix/' + path + qs, {
        method,
        headers: Object.assign(
          { 'Client-Id': this.clientId, Authorization: 'Bearer ' + token },
          body ? { 'Content-Type': 'application/json' } : {}
        ),
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 401 && this.onUnauthorized && !retried) {
        await this.onUnauthorized();
        return this.request(method, path, query, body, true);
      }
      if (res.status === 204) return null;
      let data = null;
      try { data = await res.json(); } catch (e) { /* empty */ }
      if (!res.ok) {
        const msg = (data && data.message) || res.statusText;
        throw new Error('Twitch API ' + res.status + ': ' + msg);
      }
      return data;
    }

    getUser(login) {
      return this.request('GET', 'users', { login }).then((d) => (d && d.data && d.data[0]) || null);
    }

    getStream(userId) {
      return this.request('GET', 'streams', { user_id: userId }).then((d) => (d && d.data && d.data[0]) || null);
    }

    getChannel(userId) {
      return this.request('GET', 'channels', { broadcaster_id: userId }).then((d) => (d && d.data && d.data[0]) || null);
    }

    deleteMessage(broadcasterId, moderatorId, messageId) {
      return this.request('DELETE', 'moderation/chat', {
        broadcaster_id: broadcasterId, moderator_id: moderatorId, message_id: messageId,
      });
    }

    /** duration in seconds; omit/0 for a permanent ban. */
    ban(broadcasterId, moderatorId, userId, duration, reason) {
      const data = { user_id: userId, reason: reason || '' };
      if (duration) data.duration = Math.max(1, Math.min(1209600, duration | 0));
      return this.request('POST', 'moderation/bans', {
        broadcaster_id: broadcasterId, moderator_id: moderatorId,
      }, { data });
    }

    announce(broadcasterId, moderatorId, message, color) {
      return this.request('POST', 'chat/announcements', {
        broadcaster_id: broadcasterId, moderator_id: moderatorId,
      }, { message, color: color || 'primary' });
    }

    shoutout(fromId, toId, moderatorId) {
      return this.request('POST', 'chat/shoutouts', {
        from_broadcaster_id: fromId, to_broadcaster_id: toId, moderator_id: moderatorId,
      });
    }
  }

  const api = { Helix, validateToken, authorizeUrl, SCOPES };
  root.ChatPilotHelix = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
