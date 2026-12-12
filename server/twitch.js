// ChatPilot server – Twitch OAuth (authorization code flow) and automatic token refresh.
'use strict';

const BROADCASTER_SCOPES = [
  'moderator:manage:banned_users',
  'moderator:manage:chat_messages',
  'moderator:manage:shoutouts',
  'moderator:manage:announcements',
];
const BOT_SCOPES = ['chat:read', 'chat:edit'];

class TwitchAuth {
  constructor({ clientId, clientSecret, redirectUri, fetchImpl }) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.redirectUri = redirectUri;
    this.fetch = fetchImpl || fetch;
    this._refreshing = new Map();
  }

  authorizeUrl(scopes, state, forceVerify) {
    const p = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      scope: scopes.join(' '),
      state,
    });
    if (forceVerify) p.set('force_verify', 'true');
    return 'https://id.twitch.tv/oauth2/authorize?' + p.toString();
  }

  async _tokenRequest(params) {
    const res = await this.fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(Object.assign({ client_id: this.clientId, client_secret: this.clientSecret }, params)).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('Twitch token error ' + res.status + ': ' + (data.message || 'unknown'));
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      scopes: data.scope || [],
      expires_at: Date.now() + (data.expires_in || 3600) * 1000,
    };
  }

  exchangeCode(code) { return this._tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri }); }

  async validate(accessToken) {
    const res = await this.fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: 'OAuth ' + accessToken } });
    if (!res.ok) throw new Error('Token invalid (' + res.status + ')');
    return res.json(); // { client_id, login, user_id, scopes, expires_in }
  }

  async getUser(accessToken) {
    const res = await this.fetch('https://api.twitch.tv/helix/users', {
      headers: { 'Client-Id': this.clientId, Authorization: 'Bearer ' + accessToken },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.data || !data.data[0]) throw new Error('Could not read Twitch user');
    return data.data[0]; // { id, login, display_name, profile_image_url }
  }

  /**
   * Returns a valid access token for a stored token record, refreshing it when needed.
   * @param rec  object with access_token, refresh_token, expires_at (mutated in place)
   * @param save called after a refresh so the caller can persist the record
   */
  async getAccessToken(rec, save, force) {
    if (!rec || !rec.access_token) throw new Error('Not connected');
    if (!force && rec.expires_at - Date.now() > 5 * 60 * 1000) return rec.access_token;
    // De-duplicate concurrent refreshes of the same token.
    if (this._refreshing.has(rec.refresh_token)) return this._refreshing.get(rec.refresh_token);
    const p = (async () => {
      try {
        const t = await this._tokenRequest({ grant_type: 'refresh_token', refresh_token: rec.refresh_token });
        Object.assign(rec, t, { invalid: false });
        if (save) save();
        return rec.access_token;
      } catch (e) {
        rec.invalid = true;
        if (save) save();
        throw new Error('Twitch login expired or was revoked. Log in again. (' + e.message + ')');
      }
    })();
    this._refreshing.set(rec.refresh_token, p);
    try { return await p; } finally { this._refreshing.delete(rec.refresh_token); }
  }
}

module.exports = { TwitchAuth, BROADCASTER_SCOPES, BOT_SCOPES };
