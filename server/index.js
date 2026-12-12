#!/usr/bin/env node
// ChatPilot server: hosts the dashboard and runs the shared bot (or the streamer's own bot) in every channel.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Store } = require('./store');
const { TwitchAuth, BROADCASTER_SCOPES, BOT_SCOPES } = require('./twitch');
const { BotManager, stripAccount } = require('./manager');
const { defaultConfig, mergeConfig } = require('../web/js/bot.js');
const marketplace = require('./marketplace');
const { UpdateCenter } = require('./updates');

const WEB_ROOT = path.join(__dirname, '..', 'web');
const SESSION_DAYS = 60;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
};

function createServer(env, deps) {
  deps = deps || {};
  const PUBLIC_URL = String(env.PUBLIC_URL || 'http://localhost:' + (env.PORT || 3000)).replace(/\/+$/, '');
  const SECURE = PUBLIC_URL.startsWith('https://');
  const ADMINS = String(env.ADMIN_LOGINS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  const DATA_DIR = env.DATA_DIR || path.join(__dirname, '..', 'data');
  const store = deps.store || new Store(DATA_DIR);
  const auth = deps.auth || new TwitchAuth({
    clientId: env.TWITCH_CLIENT_ID, clientSecret: env.TWITCH_CLIENT_SECRET,
    redirectUri: PUBLIC_URL + '/auth/callback', fetchImpl: deps.fetch,
  });
  const manager = new BotManager({ store, auth, WebSocketImpl: deps.WebSocketImpl });
  const pending = new Map(); // oauth state -> { kind, channelId, created }
  const packs = marketplace.loadPacks(DATA_DIR);
  const updates = new UpdateCenter({
    env, dataDir: DATA_DIR, fetchImpl: deps.fetch, exit: deps.exit,
    onAvailable: (st) => {
      console.log('Update available: ' + st.current + ' -> ' + st.latest);
      for (const rt of manager.runtimes.values()) rt.push('update', { latest: st.latest, current: st.current });
    },
  });

  // ---------- helpers ----------
  function parseCookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }
  function setCookie(res, name, value, maxAgeSec) {
    const c = name + '=' + encodeURIComponent(value) + '; Path=/; HttpOnly; SameSite=Lax' + (SECURE ? '; Secure' : '') + '; Max-Age=' + maxAgeSec;
    const prev = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c);
  }
  function hashSid(sid) { return crypto.createHash('sha256').update(sid).digest('hex'); }
  function session(req) {
    const sid = parseCookies(req).cp_sid;
    if (!sid) return null;
    const s = store.sessions[hashSid(sid)];
    if (!s || s.expires < Date.now()) return null;
    const ch = store.getChannel(s.channelId);
    return ch ? { key: hashSid(sid), channel: ch, isAdmin: ADMINS.includes(ch.login) } : null;
  }
  function json(res, code, data) {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }
  function redirect(res, to) { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > 1e6) { reject(new Error('Too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('Bad JSON')); } });
      req.on('error', reject);
    });
  }
  function newState(data) {
    const st = crypto.randomBytes(18).toString('hex');
    pending.set(st, Object.assign({ created: Date.now() }, data));
    for (const [k, v] of pending) if (Date.now() - v.created > 15 * 60 * 1000) pending.delete(k);
    return st;
  }
  function errorPage(res, msg) {
    res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;background:#0f0d15;color:#ece9f3;padding:40px">' +
      '<h2>Login problem</h2><p>' + String(msg).replace(/[<>&]/g, '') + '</p><p><a style="color:#b98bff" href="/">Back to ChatPilot</a></p>');
  }
  function botInfo(ch) {
    const shared = store.getShared();
    return {
      mode: ch.ownBot ? 'own' : 'shared',
      login: ch.ownBot ? ch.ownBot.login : (shared ? shared.login : null),
      ownInvalid: !!(ch.ownBot && ch.ownBot.tokens.invalid),
      sharedLogin: shared ? shared.login : null,
      sharedReady: !!(shared && !shared.tokens.invalid),
    };
  }

  // ---------- OAuth ----------
  async function handleCallback(req, res, url) {
    const st = pending.get(url.searchParams.get('state') || '');
    pending.delete(url.searchParams.get('state') || '');
    if (url.searchParams.get('error')) return redirect(res, '/#login-cancelled');
    if (!st) return errorPage(res, 'This login link expired. Please try again.');
    const tokens = await auth.exchangeCode(url.searchParams.get('code'));
    const user = await auth.getUser(tokens.access_token);

    if (st.kind === 'login') {
      let ch = store.getChannel(user.id);
      if (!ch) ch = { id: user.id, login: user.login, created: Date.now(), enabled: false, config: stripAccount(defaultConfig()) };
      Object.assign(ch, { login: user.login, displayName: user.display_name, avatar: user.profile_image_url, tokens });
      store.saveChannel(ch);
      const sid = crypto.randomBytes(32).toString('hex');
      store.sessions[hashSid(sid)] = { channelId: ch.id, expires: Date.now() + SESSION_DAYS * 86400000 };
      for (const [k, v] of Object.entries(store.sessions)) if (v.expires < Date.now()) delete store.sessions[k];
      store.saveSessions();
      setCookie(res, 'cp_sid', sid, SESSION_DAYS * 86400);
      manager.restart(ch.id); // picks up fresh broadcaster tokens
      return redirect(res, '/');
    }

    const ch = store.getChannel(st.channelId);
    if (!ch) return errorPage(res, 'Your session ended. Log in again.');
    if (st.kind === 'own') {
      ch.ownBot = { id: user.id, login: user.login, tokens };
      store.saveChannel(ch);
      manager.get(ch.id).log('info', 'Now using your own bot account: ' + user.login);
      await manager.restart(ch.id);
      return redirect(res, '/#settings');
    }
    if (st.kind === 'shared') {
      if (!ADMINS.includes(ch.login)) return errorPage(res, 'Only an admin can set the shared bot.');
      store.saveShared({ id: user.id, login: user.login, tokens });
      console.log('Shared bot account set to', user.login, 'by', ch.login);
      manager.restartShared();
      return redirect(res, '/#settings');
    }
    return errorPage(res, 'Unknown login type.');
  }

  // ---------- API ----------
  async function handleApi(req, res, url, s) {
    const ch = s.channel;
    const rt = manager.get(ch.id);
    const route = req.method + ' ' + url.pathname;
    switch (route) {
      case 'GET /api/me':
        return json(res, 200, {
          id: ch.id, login: ch.login, displayName: ch.displayName || ch.login, avatar: ch.avatar || '',
          isAdmin: s.isAdmin, enabled: !!ch.enabled, state: rt.state, bot: botInfo(ch), loginInvalid: !!ch.tokens.invalid,
        });
      case 'GET /api/config':
        return json(res, 200, mergeConfig(ch.config));
      case 'PUT /api/config': {
        const body = await readBody(req);
        const cfg = stripAccount(mergeConfig(body));
        // Keep usage counters that changed on the server since the dashboard loaded.
        const live = rt.engine ? rt.engine.config : ch.config;
        for (const c of cfg.commands) {
          const old = (live.commands || []).find((x) => x.id === c.id);
          if (old && (old.uses || 0) > (c.uses || 0)) c.uses = old.uses;
        }
        // Module data (points, counters…) is owned by the running bot, not the dashboard.
        cfg.moduleData = (live && live.moduleData) || cfg.moduleData || {};
        ch.config = cfg;
        store.saveChannel(ch);
        rt.setConfig(cfg);
        return json(res, 200, { ok: true });
      }
      case 'POST /api/bot': {
        const body = await readBody(req);
        try { await manager.setEnabled(ch.id, !!body.enabled); return json(res, 200, { ok: true, state: rt.state }); }
        catch (e) { return json(res, 400, { error: e.message }); }
      }
      case 'POST /api/bot/use-shared':
        delete ch.ownBot;
        store.saveChannel(ch);
        rt.log('info', 'Switched back to the shared bot.');
        await manager.restart(ch.id);
        return json(res, 200, { ok: true, bot: botInfo(ch) });
      case 'POST /api/say': {
        const body = await readBody(req);
        if (!rt.engine) return json(res, 400, { error: 'Start the bot first.' });
        rt.engine.say(String(body.text || '').slice(0, 500));
        return json(res, 200, { ok: true });
      }
      case 'POST /api/mod': {
        const body = await readBody(req);
        if (!rt.engine || !rt.engine.helix) return json(res, 400, { error: 'Start the bot first.' });
        const h = rt.engine.helix;
        try {
          if (body.action === 'delete') await h.deleteMessage(ch.id, ch.id, String(body.msgId));
          else if (body.action === 'timeout') await h.ban(ch.id, ch.id, String(body.userId), 600, 'Timed out from ChatPilot');
          else if (body.action === 'ban') await h.ban(ch.id, ch.id, String(body.userId), 0, 'Banned from ChatPilot');
          else return json(res, 400, { error: 'Unknown action' });
          return json(res, 200, { ok: true });
        } catch (e) { return json(res, 400, { error: e.message }); }
      }
      case 'GET /api/events': {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write('event: snapshot\ndata: ' + JSON.stringify(rt.snapshot()) + '\n\n');
        rt.clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 25000);
        req.on('close', () => { clearInterval(ping); rt.clients.delete(res); });
        return;
      }
      case 'GET /api/updates':
        return json(res, 200, Object.assign(updates.status(), { isAdmin: s.isAdmin }));
      case 'POST /api/updates/check':
        if (!s.isAdmin) return json(res, 403, { error: 'Admins only' });
        await updates.check();
        return json(res, 200, Object.assign(updates.status(), { isAdmin: true }));
      case 'POST /api/updates/install':
        if (!s.isAdmin) return json(res, 403, { error: 'Admins only' });
        try { await updates.install(); return json(res, 200, { ok: true }); } catch (e) { return json(res, 400, { error: e.message }); }
      case 'POST /api/updates/auto': {
        if (!s.isAdmin) return json(res, 403, { error: 'Admins only' });
        const body = await readBody(req);
        updates.setAuto(!!body.on);
        return json(res, 200, { ok: true, auto: !!body.on });
      }
      case 'GET /api/marketplace':
        return json(res, 200, marketplace.publicCatalog(packs));
      case 'POST /api/marketplace/pack': {
        const body = await readBody(req);
        const pack = packs.find((p) => p.id === body.id);
        if (!pack) return json(res, 404, { error: 'Unknown pack' });
        const cfg = mergeConfig(rt.engine ? rt.engine.config : ch.config);
        const message = body.install === false ? marketplace.uninstallPack(cfg, pack) : marketplace.installPack(cfg, pack);
        ch.config = stripAccount(cfg);
        store.saveChannel(ch);
        rt.setConfig(ch.config);
        return json(res, 200, { ok: true, message, config: ch.config });
      }
      case 'GET /api/leaderboard': {
        const cfg = rt.engine ? rt.engine.config : mergeConfig(ch.config);
        const d = (cfg.moduleData || {}).points || {};
        const top = Object.entries(d.balances || {}).sort((a, b) => b[1] - a[1]).slice(0, 25)
          .map(([login, pts]) => ({ login, name: (d.names || {})[login] || login, points: pts }));
        return json(res, 200, { top });
      }
      case 'POST /api/logout':
        delete store.sessions[s.key];
        store.saveSessions();
        setCookie(res, 'cp_sid', '', 0);
        return json(res, 200, { ok: true });
      case 'GET /api/admin': {
        if (!s.isAdmin) return json(res, 403, { error: 'Admins only' });
        const all = store.allChannels();
        return json(res, 200, {
          channels: all.length, enabled: all.filter((c) => c.enabled).length,
          ownBots: all.filter((c) => c.ownBot).length, shared: botInfo(ch),
        });
      }
      default:
        return json(res, 404, { error: 'Not found' });
    }
  }

  // ---------- static files ----------
  function serveStatic(req, res, url) {
    let p = decodeURIComponent(url.pathname);
    if (p === '/js/config.js') {
      res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' });
      return res.end('window.CHATPILOT_SERVER = ' + JSON.stringify(PUBLIC_URL) + ';\n');
    }
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(WEB_ROOT, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(WEB_ROOT)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  // ---------- router ----------
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, PUBLIC_URL);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    try {
      if (url.pathname === '/healthz') return json(res, 200, { ok: true });
      if (url.pathname === '/auth/login') {
        return redirect(res, auth.authorizeUrl(BROADCASTER_SCOPES, newState({ kind: 'login' }), url.searchParams.has('switch')));
      }
      if (url.pathname === '/auth/callback') return await handleCallback(req, res, url);
      if (url.pathname === '/auth/bot') {
        const s = session(req);
        if (!s) return redirect(res, '/');
        const kind = url.searchParams.get('kind') === 'shared' ? 'shared' : 'own';
        if (kind === 'shared' && !s.isAdmin) return errorPage(res, 'Only an admin can set the shared bot.');
        // force_verify makes Twitch show the login screen so you can pick the bot account.
        return redirect(res, auth.authorizeUrl(BOT_SCOPES, newState({ kind, channelId: s.channel.id }), true));
      }
      if (url.pathname.startsWith('/api/')) {
        const s = session(req);
        if (!s) return json(res, 401, { error: 'Not logged in' });
        // CSRF protection: browsers can't send this header cross-site without a CORS preflight (which we never allow).
        if (req.method !== 'GET' && req.headers['x-chatpilot'] !== '1') return json(res, 403, { error: 'Missing header' });
        return await handleApi(req, res, url, s);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
      return serveStatic(req, res, url);
    } catch (e) {
      console.error(req.method, url.pathname, e);
      if (!res.headersSent) {
        if (url.pathname.startsWith('/auth/')) return errorPage(res, e.message);
        json(res, 500, { error: e.message });
      }
    }
  });

  return { server, store, manager, updates, PUBLIC_URL };
}

module.exports = { createServer };

if (require.main === module) {
  const env = process.env;
  const missing = ['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET', 'PUBLIC_URL'].filter((k) => !env[k]);
  if (missing.length) {
    console.error('Missing settings: ' + missing.join(', ') + '. See README → "Hosting the server".');
    process.exit(1);
  }
  if (typeof WebSocket === 'undefined') { console.error('Node 22 or newer is required.'); process.exit(1); }
  const { server, manager, store, updates, PUBLIC_URL } = createServer(env, {
    // Windows updater: stop the bots cleanly, then exit so start-server.bat installs the update.
    exit: (code) => { manager.stopAll(); server.close(); setTimeout(() => process.exit(code), 500); },
  });
  const port = parseInt(env.PORT || '3000', 10);
  server.listen(port, async () => {
    console.log('ChatPilot server on port ' + port + ' (' + PUBLIC_URL + ')');
    if (!store.getShared()) console.log('No shared bot yet: log in as an admin and press "Connect shared bot" in Settings.');
    const n = await manager.startAll();
    console.log('Started ' + n + ' channel bot(s). Version ' + updates.current + ', updater: ' + (env.CHATPILOT_UPDATER || 'manual') + '.');
    updates.start();
  });
  const shutdown = () => { updates.stop(); manager.stopAll(); server.close(); setTimeout(() => process.exit(0), 500); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
