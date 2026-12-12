/*
 * ChatPilot – dashboard UI. Shared by the website, the Windows app (Electron)
 * and the Android/iOS apps (Capacitor).
 */
(function () {
  'use strict';

  const { BotEngine, mergeConfig, defaultConfig, uid } = window.ChatPilotBot;
  const { validateToken, authorizeUrl } = window.ChatPilotHelix;

  const STORE_KEY = 'chatpilot.config';
  const VERSION = '1.0.0';
  const DESKTOP_REDIRECT = 'http://localhost:17563';

  // ---------- platform ----------
  const isDesktop = !!(window.desktop && window.desktop.isDesktop);
  const cap = window.Capacitor;
  const isNative = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  const nativePlatform = isNative ? cap.getPlatform() : '';
  const platformName = isDesktop ? 'Windows app' : nativePlatform === 'android' ? 'Android app' : nativePlatform === 'ios' ? 'iOS app' : 'Web';
  // OAuth redirect: web and Android (served from https://localhost) can redirect back to themselves.
  const canRedirectLogin = !isDesktop && /^https?:$/.test(location.protocol);
  const webRedirect = location.origin + location.pathname.replace(/index\.html$/, '');

  // ---------- helpers ----------
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  function toast(text, ms) {
    const t = $('#toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, ms || 2800);
  }

  function loadConfig() {
    try { return mergeConfig(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); } catch (e) { return defaultConfig(); }
  }
  function persist(cfg) { localStorage.setItem(STORE_KEY, JSON.stringify(cfg || engine.config)); }

  const engine = new BotEngine(loadConfig(), { save: (c) => persist(c) });
  const cfg = () => engine.config;
  const save = () => persist();

  // ---------- tabs ----------
  $$('.nav-btn').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  function showTab(name) {
    $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
    if (name === 'dashboard') scrollChat(true);
  }

  // ---------- status / start ----------
  const startBtn = $('#startBtn');
  function setStatus(state, detail) {
    const dot = $('#statusDot');
    const map = {
      connected: ['on', 'Online'], connecting: ['wait', 'Connecting…'],
      reconnecting: ['wait', 'Reconnecting…'], disconnected: ['off', 'Offline'], error: ['err', 'Error'],
    };
    const [cls, label] = map[state] || ['off', state];
    dot.className = 'dot ' + cls;
    $('#statusText').textContent = label;
    $('#statusText').title = detail || '';
    startBtn.textContent = engine.running ? 'Stop bot' : 'Start bot';
    startBtn.classList.toggle('primary', !engine.running);
  }
  function updateChannelLabel() {
    const a = cfg().account;
    $('#channelLabel').textContent = a.channel ? '#' + a.channel + (a.username ? '  ·  as ' + a.username : '') : 'No channel set';
  }

  startBtn.addEventListener('click', async () => {
    if (engine.running) { engine.stop(); setStatus('disconnected'); return; }
    if (!cfg().account.channel) { toast('Set the channel to join first.'); showTab('settings'); $('#setChannel').focus(); return; }
    startBtn.disabled = true;
    try {
      await engine.start();
      save();
      updateChannelLabel();
      renderLogin();
    } catch (e) {
      toast(e.message, 5000);
      setStatus('error', e.message);
    } finally {
      startBtn.disabled = false;
      setStatus(engine.chat ? engine.chat.state : 'disconnected');
    }
  });

  engine.on('state', (s, d) => setStatus(s, d));

  // ---------- chat view ----------
  const chatLog = $('#chatLog');
  const MAX_LINES = 400;
  chatLog.innerHTML = '<div class="empty">Start the bot to see your chat here.</div>';

  function scrollChat(force) {
    if (force || $('#autoScroll').checked) chatLog.scrollTop = chatLog.scrollHeight;
  }
  function addChatLine(html, cls, id, login) {
    const empty = $('.empty', chatLog);
    if (empty) empty.remove();
    const div = document.createElement('div');
    div.className = 'chat-line ' + (cls || '');
    if (id) div.dataset.id = id;
    if (login) div.dataset.login = login;
    div.innerHTML = html;
    chatLog.appendChild(div);
    while (chatLog.children.length > MAX_LINES) chatLog.firstChild.remove();
    scrollChat();
  }
  function badgeHtml(m) {
    let h = '';
    if (m.isBroadcaster) h += '<span class="badge b-broadcaster">LIVE</span>';
    if (m.isMod && !m.isBroadcaster) h += '<span class="badge b-mod">MOD</span>';
    if (m.isVip) h += '<span class="badge b-vip">VIP</span>';
    if (m.isSub) h += '<span class="badge b-sub">SUB</span>';
    return h;
  }
  engine.on('message', (m) => {
    const color = m.color || '#b98bff';
    const tools = !m.self && engine.helix
      ? '<span class="mod-tools"><button title="Delete message" data-act="delete">🗑️</button><button title="Timeout 10 minutes" data-act="timeout">⏳</button><button title="Ban" data-act="ban">🚫</button></span>'
      : '';
    addChatLine(
      tools + '<span class="time">' + time(m.ts) + '</span>' + badgeHtml(m) +
      '<span class="name" style="color:' + esc(color) + '">' + esc(m.displayName) + '</span>' +
      (m.isAction ? ' ' : ': ') + '<span class="text">' + esc(m.text) + '</span>',
      (m.self ? 'self ' : '') + (m.isAction ? 'action' : ''), m.id, m.login
    );
    if (m.userId) userIds[m.login] = m.userId;
  });
  const userIds = {};
  engine.on('usernotice', (n) => {
    addChatLine('<span class="time">' + time(Date.now()) + '</span>' + esc(n.systemMsg || n.type) + (n.text ? ' — ' + esc(n.text) : ''), 'notice');
  });
  engine.on('clearmsg', (c) => { const el = $('.chat-line[data-id="' + CSS.escape(c.id) + '"]', chatLog); if (el) el.classList.add('deleted'); });
  engine.on('clearchat', (c) => {
    if (!c.login) { addChatLine('Chat was cleared by a moderator.', 'notice'); return; }
    $$('.chat-line[data-login="' + CSS.escape(c.login) + '"]', chatLog).forEach((el) => el.classList.add('deleted'));
  });
  engine.on('moderated', (e) => { const el = $('.chat-line[data-id="' + CSS.escape(e.msg.id) + '"]', chatLog); if (el) el.classList.add('deleted'); });

  chatLog.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-act]');
    if (!btn) return;
    const line = btn.closest('.chat-line');
    const login = line.dataset.login;
    const userId = userIds[login];
    if (!engine.helix || !engine.self || !engine.broadcasterId) { toast('Log in with a moderator account to do this.'); return; }
    try {
      const act = btn.dataset.act;
      if (act === 'delete') await engine.helix.deleteMessage(engine.broadcasterId, engine.self.user_id, line.dataset.id);
      if (act === 'timeout') await engine.helix.ban(engine.broadcasterId, engine.self.user_id, userId, 600, 'Timed out from ChatPilot');
      if (act === 'ban') {
        if (!confirm('Ban ' + login + ' from the channel?')) return;
        await engine.helix.ban(engine.broadcasterId, engine.self.user_id, userId, 0, 'Banned from ChatPilot');
      }
      toast(act === 'delete' ? 'Message deleted' : act === 'timeout' ? login + ' timed out for 10 minutes' : login + ' banned');
    } catch (e) { toast(e.message, 5000); }
  });

  $('#sendForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#sendInput');
    if (!engine.running) { toast('Start the bot first.'); return; }
    if (!input.value.trim()) return;
    engine.say(input.value);
    input.value = '';
  });

  // ---------- stats & log ----------
  engine.on('stats', (s) => {
    $('#stMessages').textContent = s.messages;
    $('#stChatters').textContent = s.chatters.size;
    $('#stCommands').textContent = s.commands;
    $('#stMod').textContent = s.modActions;
  });
  const botLog = $('#botLog');
  function addLog(l) {
    const div = document.createElement('div');
    div.className = 'log-line ' + l.level;
    div.innerHTML = '<span class="time">' + time(l.ts) + '</span>' + esc(l.text);
    botLog.appendChild(div);
    while (botLog.children.length > 300) botLog.firstChild.remove();
    botLog.scrollTop = botLog.scrollHeight;
  }
  engine.on('log', addLog);
  $('#clearLog').addEventListener('click', () => { botLog.innerHTML = ''; });
  engine.on('configChanged', () => { renderCommands(); renderQuotes(); });

  // ---------- modal ----------
  function openModal(title, bodyHtml, onSave, okLabel) {
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = bodyHtml;
    $('#modalOk').textContent = okLabel || 'Save';
    $('#modal').hidden = false;
    const first = $('#modalBody input, #modalBody textarea');
    if (first) setTimeout(() => first.focus(), 30);
    $('#modalOk').onclick = () => { if (onSave($('#modalBody')) !== false) closeModal(); };
  }
  function closeModal() { $('#modal').hidden = true; }
  $('#modalCancel').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  const sw = (checked, attrs) => '<label class="switch"><input type="checkbox" ' + (checked ? 'checked ' : '') + (attrs || '') + '><span></span></label>';
  const permOptions = (sel) => ['everyone', 'subscriber', 'vip', 'moderator', 'broadcaster']
    .map((p) => '<option value="' + p + '"' + (p === sel ? ' selected' : '') + '>' + p[0].toUpperCase() + p.slice(1) + '</option>').join('');
  const actionOptions = (sel) => [['delete', 'Delete message'], ['timeout', 'Timeout'], ['ban', 'Ban']]
    .map(([v, l]) => '<option value="' + v + '"' + (v === sel ? ' selected' : '') + '>' + l + '</option>').join('');

  // ---------- commands ----------
  function renderCommands() {
    const p = cfg().general.prefix || '!';
    const list = $('#commandList');
    if (!cfg().commands.length) { list.innerHTML = '<div class="empty">No custom commands yet.</div>'; }
    else {
      list.innerHTML = cfg().commands.map((c) =>
        '<div class="item' + (c.enabled ? '' : ' disabled') + '" data-id="' + c.id + '">' +
        sw(c.enabled, 'data-toggle') +
        '<div class="grow"><div class="title">' + esc(p + c.name) +
        (c.aliases && c.aliases.length ? '<span class="pill">' + esc(c.aliases.map((a) => p + a).join(' ')) + '</span>' : '') +
        (c.permission !== 'everyone' ? '<span class="pill">' + esc(c.permission) + '+</span>' : '') +
        '</div><div class="sub">' + esc(c.response) + '</div><div class="meta">Used ' + (c.uses || 0) + ' times · ' + (c.cooldown || 0) + 's cooldown</div></div>' +
        '<button class="btn small" data-edit>Edit</button><button class="btn small danger" data-del>Delete</button></div>'
      ).join('');
    }
    const b = cfg().builtins;
    const info = {
      commands: ['!commands', 'Lists your commands'], manage: ['!addcom / !editcom / !delcom', 'Mods manage commands from chat'],
      quotes: ['!quote / !addquote / !delquote', 'Quote book'], roll: ['!roll [sides]', 'Roll a die'],
      eightball: ['!8ball question', 'Magic 8-ball'], uptime: ['!uptime', 'How long you have been live'],
      game: ['!game', 'Current category'], shoutout: ['!so user', 'Mods shout out another streamer'],
      permit: ['!permit user', 'Mods allow one link'],
    };
    $('#builtinList').innerHTML = Object.keys(info).map((k) =>
      '<label class="toggle-row">' + sw(b[k], 'data-builtin="' + k + '"') + '<span>' + esc(info[k][0]) + '<small>' + esc(info[k][1]) + '</small></span></label>'
    ).join('');
  }
  $('#commandList').addEventListener('click', (e) => {
    const item = e.target.closest('.item');
    if (!item) return;
    const c = cfg().commands.find((x) => x.id === item.dataset.id);
    if (e.target.closest('[data-edit]')) editCommand(c);
    if (e.target.closest('[data-del]') && confirm('Delete ' + c.name + '?')) {
      cfg().commands = cfg().commands.filter((x) => x !== c); save(); renderCommands();
    }
  });
  $('#commandList').addEventListener('change', (e) => {
    if (!e.target.matches('[data-toggle]')) return;
    const c = cfg().commands.find((x) => x.id === e.target.closest('.item').dataset.id);
    c.enabled = e.target.checked; save(); renderCommands();
  });
  $('#builtinList').addEventListener('change', (e) => {
    const k = e.target.dataset.builtin;
    if (k) { cfg().builtins[k] = e.target.checked; save(); }
  });
  $('#addCommand').addEventListener('click', () => editCommand(null));

  function editCommand(c) {
    const isNew = !c;
    c = c || { id: uid(), name: '', aliases: [], response: '', permission: 'everyone', cooldown: 5, userCooldown: 0, enabled: true, uses: 0 };
    openModal(isNew ? 'New command' : 'Edit command',
      '<label>Command name (without ' + esc(cfg().general.prefix) + ')<input id="fName" type="text" value="' + esc(c.name) + '" autocapitalize="off"></label>' +
      '<label>Response<textarea id="fResp" maxlength="500">' + esc(c.response) + '</textarea></label>' +
      '<label>Aliases (comma separated)<input id="fAliases" type="text" value="' + esc((c.aliases || []).join(', ')) + '" autocapitalize="off"></label>' +
      '<div class="form-grid"><label>Who can use it<select id="fPerm">' + permOptions(c.permission) + '</select></label>' +
      '<label>Cooldown (seconds)<input id="fCd" type="number" min="0" value="' + (c.cooldown || 0) + '"></label>' +
      '<label>Per-user cooldown (s)<input id="fUcd" type="number" min="0" value="' + (c.userCooldown || 0) + '"></label></div>',
      (body) => {
        const name = $('#fName', body).value.trim().replace(/^\W+/, '').toLowerCase().split(/\s+/)[0] || '';
        const resp = $('#fResp', body).value.trim();
        if (!name || !resp) { toast('Name and response are required.'); return false; }
        if (cfg().commands.some((x) => x !== c && x.name === name)) { toast('A command with that name already exists.'); return false; }
        Object.assign(c, {
          name, response: resp,
          aliases: $('#fAliases', body).value.split(',').map((s) => s.trim().replace(/^\W+/, '').toLowerCase()).filter(Boolean),
          permission: $('#fPerm', body).value,
          cooldown: Math.max(0, parseInt($('#fCd', body).value, 10) || 0),
          userCooldown: Math.max(0, parseInt($('#fUcd', body).value, 10) || 0),
        });
        if (isNew) cfg().commands.push(c);
        save(); renderCommands();
      });
  }

  // ---------- timers ----------
  function renderTimers() {
    const list = $('#timerList');
    if (!cfg().timers.length) { list.innerHTML = '<div class="empty">No timers yet.</div>'; return; }
    list.innerHTML = cfg().timers.map((t) =>
      '<div class="item' + (t.enabled ? '' : ' disabled') + '" data-id="' + t.id + '">' + sw(t.enabled, 'data-toggle') +
      '<div class="grow"><div class="title">' + esc(t.name || 'Timer') + '</div><div class="sub">' + esc(t.message) + '</div>' +
      '<div class="meta">Every ' + t.interval + ' min · needs ' + t.minLines + ' chat lines</div></div>' +
      '<button class="btn small" data-edit>Edit</button><button class="btn small danger" data-del>Delete</button></div>'
    ).join('');
  }
  $('#timerList').addEventListener('click', (e) => {
    const item = e.target.closest('.item');
    if (!item) return;
    const t = cfg().timers.find((x) => x.id === item.dataset.id);
    if (e.target.closest('[data-edit]')) editTimer(t);
    if (e.target.closest('[data-del]') && confirm('Delete this timer?')) { cfg().timers = cfg().timers.filter((x) => x !== t); save(); renderTimers(); }
  });
  $('#timerList').addEventListener('change', (e) => {
    if (!e.target.matches('[data-toggle]')) return;
    const t = cfg().timers.find((x) => x.id === e.target.closest('.item').dataset.id);
    t.enabled = e.target.checked; save(); renderTimers();
  });
  $('#addTimer').addEventListener('click', () => editTimer(null));
  function editTimer(t) {
    const isNew = !t;
    t = t || { id: uid(), name: '', message: '', interval: 15, minLines: 5, enabled: true };
    openModal(isNew ? 'New timer' : 'Edit timer',
      '<label>Name<input id="fName" type="text" value="' + esc(t.name) + '"></label>' +
      '<label>Message<textarea id="fMsg" maxlength="500">' + esc(t.message) + '</textarea></label>' +
      '<div class="form-grid"><label>Every (minutes)<input id="fInt" type="number" min="1" value="' + t.interval + '"></label>' +
      '<label>Minimum chat lines<input id="fLines" type="number" min="0" value="' + t.minLines + '"></label></div>',
      (body) => {
        const msg = $('#fMsg', body).value.trim();
        if (!msg) { toast('Message is required.'); return false; }
        Object.assign(t, {
          name: $('#fName', body).value.trim(), message: msg,
          interval: Math.max(1, parseInt($('#fInt', body).value, 10) || 15),
          minLines: Math.max(0, parseInt($('#fLines', body).value, 10) || 0),
        });
        if (isNew) cfg().timers.push(t);
        save(); renderTimers();
      });
  }

  // ---------- moderation ----------
  function renderModeration() {
    const m = cfg().moderation;
    const rule = (key, title, desc, extra) => {
      const r = m[key];
      return '<div class="card"><div class="mod-rule">' + sw(r.enabled, 'data-rule="' + key + '" data-f="enabled"') +
        '<div><h2>' + title + '</h2><p class="muted small">' + desc + '</p><div class="opts">' + (extra || '') +
        '<label>Action<select data-rule="' + key + '" data-f="action">' + actionOptions(r.action) + '</select></label>' +
        '<label>Timeout length (s)<input type="number" min="1" data-rule="' + key + '" data-f="duration" value="' + r.duration + '"></label>' +
        '</div></div></div></div>';
    };
    $('#modForm').innerHTML =
      '<div class="card"><div class="form-grid">' +
      '<label class="check">' + sw(m.enabled, 'data-top="enabled"') + ' Moderation on</label>' +
      '<label class="check">' + sw(m.warn, 'data-top="warn"') + ' Tell users why their message was removed</label>' +
      '<label>Never filter<select data-top="exemptLevel">' +
      [['subscriber', 'Subscribers, VIPs and mods'], ['vip', 'VIPs and mods'], ['moderator', 'Mods only']]
        .map(([v, l]) => '<option value="' + v + '"' + (m.exemptLevel === v ? ' selected' : '') + '>' + l + '</option>').join('') +
      '</select></label></div></div>' +
      rule('bannedWords', 'Banned words', 'One per line. Wrap in slashes for a pattern, e.g. /b+a+d+/.',
        '<label style="grid-column:1/-1">Words<textarea data-rule="bannedWords" data-f="words" placeholder="one word or phrase per line">' + esc(m.bannedWords.words.join('\n')) + '</textarea></label>') +
      rule('links', 'Links', 'Blocks links except allowed sites. Mods can type !permit user to allow one link.',
        '<label style="grid-column:1/-1">Allowed sites (comma separated)<input type="text" data-rule="links" data-f="allowed" value="' + esc(m.links.allowed.join(', ')) + '"></label>' +
        '<label>Who may post links<select data-rule="links" data-f="allowLevel">' + permOptions(m.links.allowLevel) + '</select></label>') +
      rule('caps', 'Caps lock', 'Removes messages that are mostly capital letters.',
        '<label>Max % caps<input type="number" min="10" max="100" data-rule="caps" data-f="percent" value="' + m.caps.percent + '"></label>' +
        '<label>Only check if at least N letters<input type="number" min="1" data-rule="caps" data-f="minLength" value="' + m.caps.minLength + '"></label>') +
      rule('symbols', 'Symbol spam', 'Removes messages that are mostly symbols.',
        '<label>Max % symbols<input type="number" min="10" max="100" data-rule="symbols" data-f="percent" value="' + m.symbols.percent + '"></label>') +
      rule('length', 'Long messages', 'Removes walls of text.',
        '<label>Max characters<input type="number" min="20" max="500" data-rule="length" data-f="max" value="' + m.length.max + '"></label>');
  }
  $('#modForm').addEventListener('change', (e) => {
    const el = e.target;
    const m = cfg().moderation;
    const val = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (parseInt(el.value, 10) || 0) : el.value;
    if (el.dataset.top) m[el.dataset.top] = val;
    else if (el.dataset.rule) {
      const f = el.dataset.f;
      if (f === 'words') m[el.dataset.rule].words = el.value.split('\n').map((s) => s.trim()).filter(Boolean);
      else if (f === 'allowed') m[el.dataset.rule].allowed = el.value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      else m[el.dataset.rule][f] = val;
    }
    save();
  });

  // ---------- events ----------
  function renderEvents() {
    const ev = cfg().events;
    const info = {
      sub: ['New subscriber', '{user}'], resub: ['Resubscribe', '{user} {months}'], subgift: ['Gifted sub', '{user} {recipient}'],
      giftbomb: ['Community gift bomb', '{user} {amount}'], raid: ['Raid', '{user} {viewers}'], bits: ['Cheer (bits)', '{user} {amount}'],
      firstChat: ['First-time chatter', '{user}'],
    };
    $('#eventForm').innerHTML = Object.keys(info).map((k) =>
      '<div class="card"><div class="mod-rule">' + sw(ev[k].enabled, 'data-ev="' + k + '" data-f="enabled"') +
      '<div><h2>' + info[k][0] + '</h2><label>Message — variables: <code>' + info[k][1] + '</code>' +
      '<input type="text" maxlength="500" data-ev="' + k + '" data-f="message" value="' + esc(ev[k].message) + '"></label></div></div></div>'
    ).join('');
  }
  $('#eventForm').addEventListener('change', (e) => {
    const el = e.target;
    if (!el.dataset.ev) return;
    cfg().events[el.dataset.ev][el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value;
    save();
  });

  // ---------- quotes ----------
  function renderQuotes() {
    const q = cfg().quotes;
    $('#quoteList').innerHTML = q.length ? q.map((it, i) =>
      '<div class="item" data-id="' + it.id + '"><div class="grow"><div class="title">#' + (i + 1) + ' “' + esc(it.text) + '”</div>' +
      '<div class="meta">' + esc([it.game, it.by && 'added by ' + it.by, it.date].filter(Boolean).join(' · ')) + '</div></div>' +
      '<button class="btn small danger" data-del>Delete</button></div>').join('') : '<div class="empty">No quotes yet.</div>';
  }
  $('#quoteList').addEventListener('click', (e) => {
    if (!e.target.closest('[data-del]')) return;
    const id = e.target.closest('.item').dataset.id;
    if (!confirm('Delete this quote?')) return;
    cfg().quotes = cfg().quotes.filter((q) => q.id !== id); save(); renderQuotes();
  });
  $('#addQuote').addEventListener('click', () => {
    openModal('Add quote', '<label>Quote<textarea id="fQuote" maxlength="400"></textarea></label><label>Game / context (optional)<input id="fGame" type="text"></label>', (body) => {
      const text = $('#fQuote', body).value.trim();
      if (!text) return false;
      cfg().quotes.push({ id: uid(), text, game: $('#fGame', body).value.trim(), by: cfg().account.username || '', date: new Date().toISOString().slice(0, 10) });
      save(); renderQuotes();
    });
  });

  // ---------- settings / login ----------
  function renderSettings() {
    const c = cfg();
    $('#setChannel').value = c.account.channel;
    $('#setUsername').value = c.account.username;
    $('#setClientId').value = c.account.clientId;
    $('#setToken').value = '';
    $('#setPrefix').value = c.general.prefix;
    $('#setJoinMsg').value = c.general.joinMessage;
    $('#setReplies').checked = !!c.general.useReplies;
    const hints = [canRedirectLogin && !isNative ? webRedirect : null, DESKTOP_REDIRECT, 'https://localhost'].filter(Boolean);
    $('#redirectHint').textContent = Array.from(new Set(hints)).join('  and  ');
    $('#appVersion').textContent = VERSION;
    $('#platformLabel').textContent = platformName;
    renderLogin();
    updateChannelLabel();
  }

  function renderLogin() {
    const a = cfg().account;
    const box = $('#loginBox');
    const canLogin = isDesktop || canRedirectLogin;
    let html = '';
    if (a.token) {
      html += '<span>Logged in as <span class="who">' + esc(a.username || '?') + '</span></span>' +
        '<button class="btn small" id="checkLogin">Check login</button><button class="btn small danger" id="logoutBtn">Log out</button>';
    } else {
      html += '<span class="muted">Not logged in.</span>';
    }
    if (canLogin) html += '<button class="btn twitch" id="loginBtn">' + (a.token ? 'Switch account' : 'Log in with Twitch') + '</button>';
    else html += '<span class="muted small">On iPhone/iPad, paste a token under the advanced section below (or import settings exported from the website).</span>';
    box.innerHTML = html;
  }

  $('#loginBox').addEventListener('click', async (e) => {
    const id = e.target.id;
    if (id === 'logoutBtn') {
      if (engine.running) engine.stop();
      Object.assign(cfg().account, { token: '', username: '' });
      save(); renderSettings(); toast('Logged out');
    } else if (id === 'checkLogin') {
      try {
        const info = await validateToken(cfg().account.token);
        toast('OK: ' + info.login + ' · expires in ' + Math.round(info.expires_in / 86400) + ' days', 4000);
      } catch (err) { toast(err.message, 5000); }
    } else if (id === 'loginBtn') {
      startLogin();
    }
  });

  async function startLogin() {
    const clientId = cfg().account.clientId.trim();
    if (!clientId) {
      $('details.advanced').open = true;
      $('#setClientId').focus();
      toast('Add your Twitch app Client ID first (see the instructions below).', 5000);
      return;
    }
    if (isDesktop) {
      try {
        const token = await window.desktop.login(authorizeUrl(clientId, DESKTOP_REDIRECT, 'desktop'), DESKTOP_REDIRECT);
        if (token) await acceptToken(token);
      } catch (err) { toast('Login failed: ' + err.message, 5000); }
      return;
    }
    const state = uid() + uid();
    sessionStorage.setItem('chatpilot.oauthState', state);
    location.href = authorizeUrl(clientId, isNative ? 'https://localhost' : webRedirect, state);
  }

  async function acceptToken(token) {
    token = String(token).replace(/^oauth:/i, '').trim();
    const info = await validateToken(token);
    Object.assign(cfg().account, { token, username: info.login });
    if (!cfg().account.clientId) cfg().account.clientId = info.client_id;
    if (!cfg().account.channel) cfg().account.channel = info.login;
    save(); renderSettings();
    toast('Logged in as ' + info.login);
  }

  // Handle a redirect back from Twitch login (web + Android).
  (async function handleRedirect() {
    if (!location.hash || location.hash.indexOf('access_token=') === -1) {
      if (/error=/.test(location.hash)) {
        const p = new URLSearchParams(location.hash.slice(1));
        toast('Twitch login cancelled: ' + (p.get('error_description') || p.get('error')), 5000);
        history.replaceState(null, '', location.pathname + location.search);
      }
      return;
    }
    const p = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, '', location.pathname + location.search);
    const expected = sessionStorage.getItem('chatpilot.oauthState');
    sessionStorage.removeItem('chatpilot.oauthState');
    if (expected && p.get('state') !== expected) { toast('Login check failed, please try again.'); return; }
    try { await acceptToken(p.get('access_token')); showTab('settings'); } catch (err) { toast(err.message, 5000); }
  })();

  $('#saveToken').addEventListener('click', async () => {
    const t = $('#setToken').value.trim();
    if (!t) { toast('Paste a token first.'); return; }
    try { await acceptToken(t); } catch (err) { toast(err.message, 5000); }
  });

  const bindText = (sel, fn) => $(sel).addEventListener('change', (e) => { fn(e.target.value.trim()); save(); updateChannelLabel(); });
  bindText('#setChannel', (v) => { cfg().account.channel = v.toLowerCase().replace(/^#|^https?:\/\/(www\.)?twitch\.tv\//g, '').split(/[/?]/)[0]; $('#setChannel').value = cfg().account.channel; });
  bindText('#setClientId', (v) => { cfg().account.clientId = v; });
  bindText('#setPrefix', (v) => { cfg().general.prefix = v || '!'; renderCommands(); });
  bindText('#setJoinMsg', (v) => { cfg().general.joinMessage = v; });
  $('#setReplies').addEventListener('change', (e) => { cfg().general.useReplies = e.target.checked; save(); });

  // ---------- backup ----------
  $('#exportBtn').addEventListener('click', async () => {
    const json = JSON.stringify(cfg(), null, 2);
    const name = 'chatpilot-' + (cfg().account.channel || 'settings') + '.json';
    if (isDesktop && window.desktop.saveFile) { await window.desktop.saveFile(name, json); return; }
    if (isNative && navigator.share && navigator.canShare) {
      const file = new File([json], name, { type: 'application/json' });
      if (navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], title: name }); return; } catch (e) { /* fall through */ } }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('#importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (engine.running) engine.stop();
      engine.setConfig(data);
      save(); renderAll(); toast('Settings imported');
    } catch (err) { toast('That file is not a ChatPilot backup.'); }
    e.target.value = '';
  });
  $('#resetBtn').addEventListener('click', () => {
    if (!confirm('Delete all commands, timers, quotes and your login on this device?')) return;
    if (engine.running) engine.stop();
    engine.setConfig(defaultConfig());
    save(); renderAll(); toast('Reset done');
  });

  // ---------- init ----------
  function renderAll() { renderCommands(); renderTimers(); renderModeration(); renderEvents(); renderQuotes(); renderSettings(); }
  renderAll();
  setStatus('disconnected');
  if (!cfg().account.channel || !cfg().account.token) showTab('settings');

  // PWA offline support on the website only.
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !isNative) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  // Keep the bot alive between restarts of the desktop app if it was running.
  window.addEventListener('beforeunload', () => { localStorage.setItem('chatpilot.wasRunning', engine.running ? '1' : '0'); });
  if (localStorage.getItem('chatpilot.wasRunning') === '1' && cfg().account.token && cfg().account.channel && (isDesktop || isNative)) {
    setTimeout(() => startBtn.click(), 300);
  }
})();
