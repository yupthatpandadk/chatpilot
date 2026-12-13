/*
 * ChatPilot – dashboard UI. The website, the Windows app and the Android/iOS apps all show this
 * page, served by the ChatPilot server, which runs the bot in your channel 24/7.
 */
(function () {
  'use strict';

  const { mergeConfig, defaultConfig, uid } = window.ChatPilotBot;
  const { Emitter } = window.ChatPilotIRC;
  const VERSION = '2.2.0';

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

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: Object.assign({ 'X-ChatPilot': '1' }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok || !data) {
      const err = new Error((data && data.error) || 'Server error (' + res.status + ')');
      err.status = res.status;
      err.notServer = !data;
      throw err;
    }
    return data;
  }

  // ---------- find the server ----------
  const platformName = window.desktop ? 'Windows app' : (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) ? 'Phone app' : 'Web';
  const serverUrl = (localStorage.getItem('chatpilot.server') || window.CHATPILOT_SERVER || '').replace(/\/+$/, '');
  if (serverUrl && location.origin !== serverUrl) {
    location.replace(serverUrl + '/' + location.hash);
    return;
  }

  function showGate(html) {
    $('#gateBody').innerHTML = html;
    $('#gate').hidden = false;
  }

  function askForServer(msg) {
    showGate((msg ? '<p class="muted small">' + esc(msg) + '</p>' : '') +
      '<label style="width:100%">ChatPilot server address<input id="srvInput" type="text" placeholder="https://your-chatpilot-server" value="' + esc(serverUrl) + '" autocapitalize="off"></label>' +
      '<button class="btn primary" id="srvGo">Connect</button>');
    $('#srvGo').onclick = () => {
      let v = $('#srvInput').value.trim().replace(/\/+$/, '');
      if (!v) return;
      if (!/^https?:\/\//.test(v)) v = 'https://' + v;
      localStorage.setItem('chatpilot.server', v);
      location.href = v + '/';
    };
  }

  // ---------- remote bot (lives on the server) ----------
  const remote = new Emitter();
  remote.config = defaultConfig();
  remote.running = false;
  remote.me = null;
  const cfg = () => remote.config;
  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      api('PUT', '/api/config', remote.config).catch((e) => toast('Could not save: ' + e.message, 5000));
    }, 600);
  }

  let es = null;
  function connectEvents() {
    if (es) es.close();
    es = new EventSource('/api/events');
    const on = (name, fn) => es.addEventListener(name, (ev) => { try { fn(JSON.parse(ev.data)); } catch (e) { console.error(e); } });
    on('snapshot', (snap) => {
      chatLog.innerHTML = '';
      if (!snap.chat.length) chatLog.innerHTML = '<div class="empty">' + (remote.running ? 'Waiting for chat messages…' : 'Start the bot to see your chat here.') + '</div>';
      for (const item of snap.chat) remote.emit(item.type, item.data);
      botLog.innerHTML = '';
      for (const l of snap.logs) remote.emit('log', l);
      remote.emit('stats', snap.stats);
      remote.emit('state', snap.state);
    });
    ['message', 'usernotice', 'clearmsg', 'clearchat', 'log', 'stats'].forEach((n) => on(n, (d) => remote.emit(n, d)));
    on('moderated', (d) => remote.emit('moderated', d));
    on('update', (d) => { toast('ChatPilot ' + d.latest + ' is available. See the Update Center.', 6000); loadUpdates(true); });
    on('state', (d) => remote.emit('state', d.state, d.detail));
    on('config', (c) => { remote.config = mergeConfig(c); renderCommands(); renderQuotes(); renderMarket(); });
    es.onerror = () => { if (es.readyState === 2) setTimeout(connectEvents, 5000); };
  }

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
    startBtn.textContent = remote.running ? 'Stop bot' : 'Start bot';
    startBtn.classList.toggle('primary', !remote.running);
  }
  function updateChannelLabel() {
    const me = remote.me;
    if (!me) return;
    $('#channelLabel').textContent = (me.platform === 'kick' ? 'Kick · ' : 'Twitch · ') + me.login + (me.bot.login ? '  ·  bot: ' + me.bot.login : '');
  }

  startBtn.addEventListener('click', async () => {
    const enable = !remote.running;
    startBtn.disabled = true;
    try {
      await api('POST', '/api/bot', { enabled: enable });
      remote.running = enable;
      if (remote.me) remote.me.enabled = enable;
      toast(enable ? 'Bot is joining your chat. It keeps running even when you close this app.' : 'Bot stopped.', 4000);
    } catch (e) {
      toast(e.message, 6000);
    } finally {
      startBtn.disabled = false;
      startBtn.textContent = remote.running ? 'Stop bot' : 'Start bot';
      startBtn.classList.toggle('primary', !remote.running);
    }
  });
  remote.on('state', (s, d) => setStatus(s, d));

  // ---------- chat view ----------
  const chatLog = $('#chatLog');
  const MAX_LINES = 400;
  chatLog.innerHTML = '<div class="empty">Start the bot to see your chat here.</div>';

  function scrollChat(force) {
    if (force || $('#autoScroll').checked) chatLog.scrollTop = chatLog.scrollHeight;
  }
  function addChatLine(html, cls, id, login, userId) {
    const empty = $('.empty', chatLog);
    if (empty) empty.remove();
    const div = document.createElement('div');
    div.className = 'chat-line ' + (cls || '');
    if (id) div.dataset.id = id;
    if (login) div.dataset.login = login;
    if (userId) div.dataset.uid = userId;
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
  remote.on('message', (m) => {
    const color = m.color || '#b98bff';
    const tools = !m.self && !m.isBroadcaster
      ? '<span class="mod-tools"><button title="Delete message" data-act="delete">🗑️</button><button title="Timeout 10 minutes" data-act="timeout">⏳</button><button title="Ban" data-act="ban">🚫</button></span>'
      : '';
    addChatLine(
      tools + '<span class="time">' + time(m.ts) + '</span>' + badgeHtml(m) +
      '<span class="name" style="color:' + esc(color) + '">' + esc(m.displayName) + '</span>' +
      (m.isAction ? ' ' : ': ') + '<span class="text">' + esc(m.text) + '</span>',
      (m.self ? 'self ' : '') + (m.isAction ? 'action' : ''), m.id, m.login, m.userId
    );
  });
  remote.on('usernotice', (n) => {
    addChatLine('<span class="time">' + time(Date.now()) + '</span>' + esc(n.systemMsg || n.type) + (n.text ? ' — ' + esc(n.text) : ''), 'notice');
  });
  remote.on('clearmsg', (c) => { const el = $('.chat-line[data-id="' + CSS.escape(c.id) + '"]', chatLog); if (el) el.classList.add('deleted'); });
  remote.on('clearchat', (c) => {
    if (!c.login) { addChatLine('Chat was cleared by a moderator.', 'notice'); return; }
    $$('.chat-line[data-login="' + CSS.escape(c.login) + '"]', chatLog).forEach((el) => el.classList.add('deleted'));
  });
  remote.on('moderated', (e) => { const el = $('.chat-line[data-id="' + CSS.escape(e.id) + '"]', chatLog); if (el) el.classList.add('deleted'); });

  chatLog.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-act]');
    if (!btn) return;
    const line = btn.closest('.chat-line');
    const login = line.dataset.login;
    const act = btn.dataset.act;
    if (act === 'ban' && !confirm('Ban ' + login + ' from your channel?')) return;
    try {
      await api('POST', '/api/mod', { action: act, msgId: line.dataset.id, userId: line.dataset.uid });
      toast(act === 'delete' ? 'Message deleted' : act === 'timeout' ? login + ' timed out for 10 minutes' : login + ' banned');
    } catch (e) { toast(e.message, 5000); }
  });

  $('#sendForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#sendInput');
    if (!input.value.trim()) return;
    if (!remote.running) { toast('Start the bot first.'); return; }
    const text = input.value;
    input.value = '';
    try { await api('POST', '/api/say', { text }); } catch (err) { toast(err.message); input.value = text; }
  });

  // ---------- stats & log ----------
  remote.on('stats', (s) => {
    $('#stMessages').textContent = s.messages;
    $('#stChatters').textContent = s.chatters;
    $('#stCommands').textContent = s.commands;
    $('#stMod').textContent = s.modActions;
  });
  const botLog = $('#botLog');
  remote.on('log', (l) => {
    const div = document.createElement('div');
    div.className = 'log-line ' + l.level;
    div.innerHTML = '<span class="time">' + time(l.ts) + '</span>' + esc(l.text);
    botLog.appendChild(div);
    while (botLog.children.length > 300) botLog.firstChild.remove();
    botLog.scrollTop = botLog.scrollHeight;
  });
  $('#clearLog').addEventListener('click', () => { botLog.innerHTML = ''; });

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
      giftbomb: ['Community gift bomb', '{user} {amount}'], raid: ['Raid (Twitch)', '{user} {viewers}'], bits: ['Cheer (Twitch bits) / Kicks gift', '{user} {amount}'],
      firstChat: ['First-time chatter (Twitch)', '{user}'],
      follow: ['New follower (Kick)', '{user}'],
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
      cfg().quotes.push({ id: uid(), text, game: $('#fGame', body).value.trim(), by: remote.me ? remote.me.displayName : '', date: new Date().toISOString().slice(0, 10) });
      save(); renderQuotes();
    });
  });

  // ---------- marketplace ----------
  let market = null;
  let marketKind = 'modules';
  let marketCat = '';
  async function loadMarket() {
    if (!market) {
      try { market = await api('GET', '/api/marketplace'); } catch (e) { $('#marketGrid').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; return; }
    }
    renderMarket();
  }
  const modOn = (id) => !!(cfg().modules[id] && cfg().modules[id].enabled);
  const packOn = (id) => cfg().packs.some((p) => p.id === id);

  function renderMarket() {
    if (!market) return;
    const q = $('#marketSearch').value.trim().toLowerCase();
    let items = [];
    if (marketKind !== 'packs') items = items.concat(market.modules.map((m) => Object.assign({ kind: 'module', on: modOn(m.id) }, m)));
    if (marketKind !== 'modules') items = items.concat(market.packs.map((p) => Object.assign({ kind: 'pack', on: packOn(p.id) }, p)));
    if (marketKind === 'installed') items = items.filter((i) => i.on);
    const cats = Array.from(new Set(items.map((i) => i.category)));
    $('#marketCats').innerHTML = cats.length > 1 ? ['<button class="chip' + (!marketCat ? ' active' : '') + '" data-cat="">All</button>']
      .concat(cats.map((c) => '<button class="chip' + (marketCat === c ? ' active' : '') + '" data-cat="' + esc(c) + '">' + esc(c) + '</button>')).join('') : '';
    if (marketCat) items = items.filter((i) => i.category === marketCat);
    if (q) items = items.filter((i) => (i.name + ' ' + i.description + ' ' + (i.commands || []).join(' ')).toLowerCase().includes(q));
    if (!items.length) { $('#marketGrid').innerHTML = '<div class="empty">' + (marketKind === 'installed' ? 'Nothing installed yet.' : 'Nothing found.') + '</div>'; return; }
    $('#marketGrid').innerHTML = items.map((i) => {
      const extra = i.kind === 'module'
        ? (i.commands && i.commands.length ? '<div class="mcmds">' + i.commands.map((c) => '<code>' + esc(c) + '</code>').join(' ') + '</div>' : '')
        : '<div class="mcmds">' + esc(i.summary) + (i.preview && i.preview.length ? '<br>' + i.preview.map((c) => '<code>' + esc(c) + '</code>').join(' ') : '') + '</div>';
      const actions = i.kind === 'module'
        ? sw(i.on, 'data-mod="' + esc(i.id) + '"') + '<span class="grow small muted">' + (i.on ? 'On' : 'Off') + '</span>' +
          (i.settings && i.settings.length ? '<button class="btn small" data-modset="' + esc(i.id) + '">Settings</button>' : '')
        : '<span class="grow small muted">' + (i.on ? '✅ Installed' : '') + '</span>' +
          '<button class="btn small ' + (i.on ? 'danger' : 'primary') + '" data-pack="' + esc(i.id) + '" data-install="' + (i.on ? '0' : '1') + '">' + (i.on ? 'Remove' : 'Install') + '</button>';
      return '<div class="mcard' + (i.on ? ' on' : '') + '"><div class="mhead"><div class="micon">' + esc(i.icon || '🧩') + '</div><div><div class="mname">' + esc(i.name) + '</div>' +
        '<div class="mcat">' + (i.kind === 'module' ? 'Module' : 'Content pack') + ' · ' + esc(i.category) + (i.custom ? ' · custom' : '') + '</div></div></div>' +
        '<p>' + esc(i.description) + '</p>' + extra + '<div class="mactions">' + actions + '</div></div>';
    }).join('');
  }
  $('#marketTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]'); if (!b) return;
    marketKind = b.dataset.kind; marketCat = '';
    $$('#marketTabs .chip').forEach((c) => c.classList.toggle('active', c === b));
    renderMarket();
  });
  $('#marketCats').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) { marketCat = b.dataset.cat; renderMarket(); } });
  $('#marketSearch').addEventListener('input', renderMarket);
  $('#marketGrid').addEventListener('change', (e) => {
    const id = e.target.dataset.mod; if (!id) return;
    const m = cfg().modules[id] = cfg().modules[id] || { enabled: false, settings: {} };
    m.enabled = e.target.checked;
    const info = market.modules.find((x) => x.id === id);
    if (m.enabled) for (const r of info.requires || []) {
      if (!modOn(r)) { cfg().modules[r] = Object.assign(cfg().modules[r] || { settings: {} }, { enabled: true }); toast('Also turned on ' + market.modules.find((x) => x.id === r).name + ' (needed).'); }
    }
    save(); renderMarket();
  });
  $('#marketGrid').addEventListener('click', async (e) => {
    const set = e.target.closest('[data-modset]');
    if (set) { moduleSettings(set.dataset.modset); return; }
    const b = e.target.closest('[data-pack]');
    if (!b) return;
    const install = b.dataset.install === '1';
    if (!install && !confirm('Remove this pack? Its commands and timers are deleted (including your edits to them).')) return;
    b.disabled = true;
    try {
      const r = await api('POST', '/api/marketplace/pack', { id: b.dataset.pack, install });
      remote.config = mergeConfig(r.config);
      renderAll(); renderMarket();
      toast(r.message);
    } catch (err) { toast(err.message, 5000); b.disabled = false; }
  });

  async function moduleSettings(id) {
    const info = market.modules.find((x) => x.id === id);
    const conf = cfg().modules[id] = cfg().modules[id] || { enabled: false, settings: {} };
    const val = Object.assign({}, info.defaults, conf.settings || {});
    const field = (f) => {
      const v = val[f.key];
      const help = f.help ? ' <span class="small">(' + esc(f.help) + ')</span>' : '';
      if (f.type === 'bool') return '<label class="check"><input type="checkbox" data-k="' + f.key + '"' + (v ? ' checked' : '') + '> ' + esc(f.label) + '</label>';
      if (f.type === 'textarea') return '<label>' + esc(f.label) + help + '<textarea data-k="' + f.key + '" rows="5">' + esc(v) + '</textarea></label>';
      if (f.type === 'select') return '<label>' + esc(f.label) + '<select data-k="' + f.key + '">' + f.options.map((o) => '<option' + (o === v ? ' selected' : '') + '>' + esc(o) + '</option>').join('') + '</select></label>';
      return '<label>' + esc(f.label) + help + '<input type="' + (f.type === 'number' ? 'number' : 'text') + '" data-k="' + f.key + '" value="' + esc(v) + '"></label>';
    };
    let extra = '';
    if (id === 'points') {
      try {
        const lb = await api('GET', '/api/leaderboard');
        extra = '<h2 style="margin-top:8px">Leaderboard</h2>' + (lb.top.length ? '<table class="lb">' + lb.top.slice(0, 10).map((t, i) => '<tr><td>' + (i + 1) + '. ' + esc(t.name) + '</td><td>' + t.points.toLocaleString() + '</td></tr>').join('') + '</table>' : '<p class="muted small">Nobody has points yet.</p>');
      } catch (e) { /* ignore */ }
    }
    openModal(info.icon + ' ' + info.name, info.settings.map(field).join('') + extra, (body) => {
      const out = {};
      for (const f of info.settings) {
        const el = $('[data-k="' + f.key + '"]', body);
        out[f.key] = f.type === 'bool' ? el.checked : f.type === 'number' ? (parseFloat(el.value) || 0) : el.value;
      }
      conf.settings = out;
      save(); renderMarket(); toast('Saved');
    });
  }
  $$('.nav-btn[data-tab="market"]').forEach((b) => b.addEventListener('click', loadMarket));

  // ---------- update center ----------
  let upd = null;
  let appVersion = null;
  async function getAppVersion() {
    try {
      if (window.desktop && window.desktop.getVersion) return { kind: 'windows', version: await window.desktop.getVersion() };
      const cap = window.Capacitor;
      if (cap && cap.Plugins && cap.Plugins.App && cap.isNativePlatform && cap.isNativePlatform()) {
        const info = await cap.Plugins.App.getInfo();
        return { kind: cap.getPlatform(), version: info.version };
      }
    } catch (e) { /* ignore */ }
    return { kind: 'web', version: null };
  }
  const newerThan = (a, b) => {
    const p = (v) => (String(v || '').match(/\d+/g) || [0, 0, 0]).slice(0, 3).map(Number);
    const x = p(a); const y = p(b);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
    return false;
  };
  function mdToHtml(md) {
    const lines = esc(md).split(/\r?\n/);
    let out = ''; let inList = false;
    const inline = (t) => t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    for (const l of lines) {
      const li = /^\s*[-*]\s+(.*)/.exec(l);
      if (li) { if (!inList) { out += '<ul>'; inList = true; } out += '<li>' + inline(li[1]) + '</li>'; continue; }
      if (inList) { out += '</ul>'; inList = false; }
      const h = /^#{1,6}\s+(.*)/.exec(l);
      if (h) out += '<h3>' + inline(h[1]) + '</h3>';
      else if (l.trim()) out += '<p style="margin:4px 0">' + inline(l) + '</p>';
    }
    return out + (inList ? '</ul>' : '');
  }
  async function loadUpdates(quiet) {
    try { upd = await api('GET', '/api/updates'); } catch (e) { if (!quiet) $('#updBody').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; return; }
    if (!appVersion) appVersion = await getAppVersion();
    const appOutdated = appVersion.version && upd.latest && newerThan(upd.latest, appVersion.version);
    $('#updDot').hidden = !(upd.updateAvailable && upd.isAdmin) && !appOutdated;
    renderUpdates();
  }
  function renderUpdates() {
    if (!upd) return;
    const u = upd;
    $('#updCheck').hidden = !u.isAdmin;
    let html = '';
    // Server
    html += '<div class="card"><h2>🖥️ ChatPilot server</h2>';
    if (u.installing) html += '<div class="banner">Installing the update… the bot reconnects by itself in a minute or two.</div>';
    else if (u.updateAvailable) html += '<div class="banner">Version ' + esc(u.latest) + ' is available.</div>';
    else if (u.latest) html += '<div class="banner ok">You are up to date.</div>';
    if (u.lastResult && u.lastResult.message) html += '<div class="banner ' + (u.lastResult.ok ? 'ok' : 'bad') + '">Last update: ' + esc(u.lastResult.message) + (u.lastResult.at ? ' (' + esc(new Date(u.lastResult.at).toLocaleString()) + ')' : '') + '</div>';
    if (u.lastError) html += '<div class="banner bad">Could not reach GitHub: ' + esc(u.lastError) + '</div>';
    html += '<div class="ver-row"><div><b>' + esc(u.current) + '</b><span>installed</span></div><div><b>' + esc(u.latest || '…') + '</b><span>latest on GitHub</span></div>' +
      '<div><b style="font-size:1rem;margin-top:6px">' + (u.lastChecked ? esc(new Date(u.lastChecked).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) : 'not yet') + '</b><span>last checked</span></div></div>';
    if (u.isAdmin) {
      if (u.canSelfUpdate) {
        html += '<div class="row">' + (u.updateAvailable && !u.installing ? '<button class="btn primary" id="updInstall">Install ' + esc(u.latest) + ' now</button>' : '') +
          '<label class="toggle-row">' + sw(u.auto, 'id="updAuto"') + '<span>Install updates automatically</span></label></div>';
      } else {
        html += '<p class="muted small">This server was not installed with the ChatPilot installer, so it can\'t update itself. To update: on Ubuntu, run the installer command again; on Windows, use <code>start-server.bat</code>; with Docker, run <code>git pull && docker compose up -d --build</code>.</p>';
      }
    } else {
      html += '<p class="muted small">The ChatPilot admin installs server updates.</p>';
    }
    html += '</div>';
    // This app
    const dl = u.downloads || {};
    html += '<div class="card"><h2>📱 This app</h2>';
    if (appVersion.kind === 'web') html += '<p class="muted">The website always runs the server\'s newest version, so there is nothing to install.</p>';
    else {
      const out = u.latest && newerThan(u.latest, appVersion.version);
      html += '<div class="ver-row"><div><b>' + esc(appVersion.version || '?') + '</b><span>your ' + esc(appVersion.kind) + ' app</span></div><div><b>' + esc(u.latest || '…') + '</b><span>latest</span></div></div>';
      const link = appVersion.kind === 'windows' ? dl.windows : appVersion.kind === 'android' ? dl.android : null;
      if (out && link) html += '<a class="btn primary" href="' + esc(link) + '" target="_blank" rel="noopener">Download ' + esc(u.latest) + '</a>';
      else if (out && appVersion.kind === 'ios') html += '<p class="muted small">A new version is available. Update it from Xcode or TestFlight.</p>';
      else html += '<p class="muted small">Your app is up to date. Most new features arrive through the server, so you rarely need to reinstall.</p>';
    }
    html += '<div class="row" style="margin-top:10px">' +
      (dl.windows ? '<a class="btn small" href="' + esc(dl.windows) + '" target="_blank" rel="noopener">Windows installer</a>' : '') +
      (dl.android ? '<a class="btn small" href="' + esc(dl.android) + '" target="_blank" rel="noopener">Android APK</a>' : '') +
      (u.release ? '<a class="btn small ghost" href="' + esc(u.release.url) + '" target="_blank" rel="noopener">Release on GitHub</a>' : '') + '</div></div>';
    // Notes
    if (u.release && u.release.notes) {
      html += '<div class="card"><h2>📝 What\'s new in ' + esc(u.release.name) + '</h2><div class="notes">' + mdToHtml(u.release.notes) + '</div>' +
        (u.release.publishedAt ? '<p class="muted small">Released ' + esc(new Date(u.release.publishedAt).toLocaleDateString()) + '</p>' : '') + '</div>';
    }
    $('#updBody').innerHTML = html;
  }
  $('#updCheck').addEventListener('click', async () => {
    $('#updCheck').disabled = true;
    try { upd = Object.assign(await api('POST', '/api/updates/check'), {}); renderUpdates(); toast(upd.updateAvailable ? 'Update available: ' + upd.latest : 'You are up to date'); } catch (e) { toast(e.message); }
    $('#updCheck').disabled = false;
  });
  $('#updBody').addEventListener('click', async (e) => {
    if (e.target.id !== 'updInstall') return;
    if (!confirm('Install ChatPilot ' + upd.latest + '? The bot goes offline for about a minute while the server restarts.')) return;
    try {
      await api('POST', '/api/updates/install');
      upd.installing = true; renderUpdates();
      const from = upd.current;
      const poll = setInterval(async () => {
        try {
          const s = await api('GET', '/api/updates');
          if (s.current !== from) { clearInterval(poll); toast('Updated to ' + s.current + '! Reloading…'); setTimeout(() => location.reload(), 1500); }
        } catch (err) { /* server restarting */ }
      }, 5000);
    } catch (err) { toast(err.message, 6000); }
  });
  $('#updBody').addEventListener('change', async (e) => {
    if (e.target.id !== 'updAuto') return;
    try { await api('POST', '/api/updates/auto', { on: e.target.checked }); upd.auto = e.target.checked; toast(e.target.checked ? 'Updates install automatically' : 'Automatic updates off'); } catch (err) { toast(err.message); }
  });
  $$('.nav-btn[data-tab="updates"]').forEach((b) => b.addEventListener('click', () => loadUpdates()));

  // ---------- settings: account & bot ----------
  function renderSettings() {
    const c = cfg();
    const me = remote.me;
    $('#setPrefix').value = c.general.prefix;
    $('#setJoinMsg').value = c.general.joinMessage;
    $('#setReplies').checked = !!c.general.useReplies;
    $('#appVersion').textContent = VERSION;
    $('#platformLabel').textContent = platformName;
    if (!me) return;
    $('#accountBox').innerHTML =
      (me.avatar ? '<img class="avatar" src="' + esc(me.avatar) + '" alt="">' : '') +
      '<span>Logged in as <span class="who">' + esc(me.displayName) + '</span> on ' + (me.platform === 'kick' ? 'Kick' : 'Twitch') + '</span>' +
      '<button class="btn small" data-a="switch">Switch account</button><button class="btn small danger" data-a="logout">Log out</button>';
    const b = me.bot;
    let bot = '';
    if (b.mode === 'own') {
      bot = '<span>Your own bot: <span class="who">' + esc(b.login) + '</span>' + (b.ownInvalid ? ' <span class="pill" style="color:var(--err)">needs login</span>' : '') + '</span>' +
        '<button class="btn small" data-a="own">Reconnect / change</button>' +
        (b.sharedLogin ? '<button class="btn small" data-a="shared">Use shared bot (' + esc(b.sharedLogin) + ')</button>' : '');
    } else {
      bot = (b.sharedReady
        ? '<span>Using the shared bot <span class="who">' + esc(b.sharedLogin) + '</span></span>'
        : '<span class="muted">The shared bot isn\'t set up yet. Connect your own bot account, or ask the admin.</span>') +
        '<button class="btn ' + (me.platform === 'kick' ? 'kick' : 'twitch') + '" data-a="own">Use my own bot account</button>';
    }
    $('#botBox').innerHTML = bot;
    $('#modHint').textContent = '/mod ' + (b.login || 'botname');
    $('#modHint').parentElement.hidden = me.platform === 'kick';
    $('#adminCard').hidden = !me.isAdmin || me.platform === 'kick';
    if (me.isAdmin) {
      $('#adminBox').innerHTML = '<span>Shared bot: <span class="who">' + esc(b.sharedLogin || 'not set') + '</span>' +
        (b.sharedLogin && !b.sharedReady ? ' <span class="pill" style="color:var(--err)">needs login</span>' : '') + '</span>' +
        '<button class="btn twitch" data-a="setShared">' + (b.sharedLogin ? 'Replace shared bot' : 'Connect shared bot') + '</button>';
    }
    updateChannelLabel();
  }

  document.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    switch (a.dataset.a) {
      case 'logout':
        await api('POST', '/api/logout').catch(() => {});
        location.reload();
        break;
      case 'switch':
        await api('POST', '/api/logout').catch(() => {});
        location.href = remote.me && remote.me.platform === 'kick' ? '/' : '/auth/login?switch=1';
        break;
      case 'own':
        if (!confirm('You will be asked to log in. Sign in with the bot account (not your main account).\n\nTip: use a private window, or log out first, if it signs you in automatically.')) return;
        location.href = '/auth/bot?kind=own';
        break;
      case 'setShared':
        if (!confirm('Sign in to Twitch as the SHARED bot account on the next screen.')) return;
        location.href = '/auth/bot?kind=shared';
        break;
      case 'shared':
        try { const r = await api('POST', '/api/bot/use-shared'); remote.me.bot = r.bot; renderSettings(); toast('Switched to the shared bot'); } catch (err) { toast(err.message); }
        break;
      default: break;
    }
  });

  const bindText = (sel, fn) => $(sel).addEventListener('change', (e) => { fn(e.target.value.trim()); save(); });
  bindText('#setPrefix', (v) => { cfg().general.prefix = v || '!'; renderCommands(); });
  bindText('#setJoinMsg', (v) => { cfg().general.joinMessage = v; });
  $('#setReplies').addEventListener('change', (e) => { cfg().general.useReplies = e.target.checked; save(); });

  // ---------- backup ----------
  $('#exportBtn').addEventListener('click', async () => {
    const json = JSON.stringify(cfg(), null, 2);
    const name = 'chatpilot-' + (remote.me ? remote.me.login : 'settings') + '.json';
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
      delete data.account;
      remote.config = mergeConfig(data);
      save(); renderAll(); toast('Settings imported');
    } catch (err) { toast('That file is not a ChatPilot backup.'); }
    e.target.value = '';
  });
  $('#resetBtn').addEventListener('click', () => {
    if (!confirm('Delete all commands, timers, quotes and settings for your channel?')) return;
    remote.config = defaultConfig();
    save(); renderAll(); toast('Reset done');
  });

  // ---------- init ----------
  function renderAll() { renderCommands(); renderTimers(); renderModeration(); renderEvents(); renderQuotes(); renderSettings(); }

  async function boot() {
    let me;
    try {
      me = await api('GET', '/api/me');
    } catch (e) {
      if (e.status === 401) {
        let kickOn = false;
        try { kickOn = (await api('GET', '/api/platforms')).kick; } catch (err) { /* older server */ }
        showGate('<div class="row" style="justify-content:center"><a class="btn twitch" href="/auth/login">Log in with Twitch</a>' +
          (kickOn ? '<a class="btn kick" href="/auth/login?platform=kick">Log in with Kick</a>' : '') + '</div>' +
          '<p class="muted small">Log in with the account of the channel you stream on. The ChatPilot bot then joins your chat.</p>' +
          (location.hash === '#login-cancelled' ? '<p class="small" style="color:var(--warn)">Login was cancelled.</p>' : ''));
        return;
      }
      askForServer(e.notServer ? 'This page needs a ChatPilot server.' : e.message);
      return;
    }
    remote.me = me;
    remote.running = me.enabled;
    remote.config = mergeConfig(await api('GET', '/api/config'));
    renderAll();
    setStatus(me.state);
    connectEvents();
    loadUpdates(true);
    if (me.loginInvalid) toast('Your Twitch login expired. Use "Switch account" in Settings to log in again.', 8000);
    if (location.hash === '#settings') { showTab('settings'); history.replaceState(null, '', location.pathname); }
    else if (!me.enabled) showTab('settings');
  }
  setStatus('disconnected');
  boot();
})();
