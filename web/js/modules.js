/*
 * ChatPilot – Marketplace modules. Each module adds chat features and can be switched on per channel.
 *
 * A module looks like:
 *   { id, name, icon, category, description, commands: ['!points', ...],
 *     defaults: {...},                         // default settings
 *     settings: [{ key, label, type: 'text'|'number'|'bool'|'select', options?, help? }],
 *     onMessage(ctx, msg),                     // every chat message (optional)
 *     onCommand(ctx, name, args, msg) -> bool, // return true if handled (optional)
 *     onTick(ctx) }                            // every 10 seconds (optional)
 *
 * ctx gives: settings, data (saved per channel), save(), say(text), reply(msg, text), level(msg),
 *            isMod(msg), prefix, points (helpers from the Loyalty module), fill(template, vars).
 */
(function (root) {
  'use strict';

  const rand = (n) => Math.floor(Math.random() * n);
  const clean = (s) => String(s || '').replace(/^@/, '').toLowerCase();
  const num = (s) => { const n = parseInt(String(s).replace(/[^\d-]/g, ''), 10); return Number.isFinite(n) ? n : NaN; };

  // ---------------------------------------------------------------- Loyalty points
  const points = {
    id: 'points',
    name: 'Loyalty points',
    icon: '🪙',
    category: 'Engagement',
    description: 'Viewers earn points for chatting and watching. They can check them, see a leaderboard and give points to friends. Other modules (mini-games, giveaways) can use the points.',
    commands: ['!points', '!top', '!give user amount', '!addpoints user amount (mods)'],
    defaults: { currency: 'points', perMessage: 1, messageCooldown: 30, perMinuteActive: 2, subMultiplier: 2, startingPoints: 0 },
    settings: [
      { key: 'currency', label: 'Name of your points', type: 'text', help: 'e.g. coins, cookies, bits of love' },
      { key: 'perMessage', label: 'Points per chat message', type: 'number' },
      { key: 'messageCooldown', label: 'Seconds between paid messages', type: 'number' },
      { key: 'perMinuteActive', label: 'Points per minute for active chatters', type: 'number' },
      { key: 'subMultiplier', label: 'Subscriber multiplier', type: 'number' },
    ],
    onMessage(ctx, m) {
      const d = ctx.data;
      d.balances = d.balances || {};
      d.lastPaid = d.lastPaid || {};
      d.active = d.active || {};
      d.names = d.names || {};
      d.names[m.login] = m.displayName;
      d.active[m.login] = { ts: Date.now(), sub: m.isSub };
      const now = Date.now();
      if (!d.lastPaid[m.login] || now - d.lastPaid[m.login] >= ctx.settings.messageCooldown * 1000) {
        d.lastPaid[m.login] = now;
        ctx.points.add(m.login, ctx.settings.perMessage * (m.isSub ? ctx.settings.subMultiplier : 1), true);
      }
    },
    onTick(ctx) {
      const d = ctx.data;
      const now = Date.now();
      if (d.lastTick && now - d.lastTick < 60000) return;
      d.lastTick = now;
      for (const [login, a] of Object.entries(d.active || {})) {
        if (now - a.ts > 10 * 60000) { delete d.active[login]; continue; }
        ctx.points.add(login, ctx.settings.perMinuteActive * (a.sub ? ctx.settings.subMultiplier : 1), true);
      }
      d.lastPaid = {}; // keep the data file small
      ctx.save();
    },
    onCommand(ctx, name, args, m) {
      const cur = ctx.settings.currency;
      if (name === 'points') {
        const who = clean(args[0]) || m.login;
        ctx.reply(m, (who === m.login ? 'You have ' : who + ' has ') + ctx.points.get(who).toLocaleString() + ' ' + cur + '.');
        return true;
      }
      if (name === 'top' || name === 'leaderboard') {
        if (!ctx.cooldown('top', 15, m)) return true;
        const top = ctx.points.top(5);
        ctx.say(top.length ? '🏆 Top ' + cur + ': ' + top.map((t, i) => (i + 1) + '. ' + t.name + ' (' + t.points.toLocaleString() + ')').join(' · ') : 'Nobody has any ' + cur + ' yet!');
        return true;
      }
      if (name === 'give') {
        const to = clean(args[0]); const n = num(args[1]);
        if (!to || !(n > 0)) { ctx.reply(m, 'Usage: ' + ctx.prefix + 'give user amount'); return true; }
        if (to === m.login) return true;
        if (ctx.points.get(m.login) < n) { ctx.reply(m, 'You only have ' + ctx.points.get(m.login) + ' ' + cur + '.'); return true; }
        ctx.points.add(m.login, -n); ctx.points.add(to, n);
        ctx.say(m.displayName + ' gave ' + n + ' ' + cur + ' to ' + to + '! 💸');
        return true;
      }
      if (name === 'addpoints' || name === 'removepoints') {
        if (!ctx.isMod(m)) return true;
        const to = clean(args[0]); let n = num(args[1]);
        if (!to || !Number.isFinite(n)) { ctx.reply(m, 'Usage: ' + ctx.prefix + name + ' user amount'); return true; }
        if (name === 'removepoints') n = -Math.abs(n);
        ctx.points.add(to, n);
        ctx.reply(m, to + ' now has ' + ctx.points.get(to) + ' ' + cur + '.');
        return true;
      }
      return false;
    },
  };

  // ---------------------------------------------------------------- Giveaways
  const giveaway = {
    id: 'giveaway',
    name: 'Giveaways',
    icon: '🎁',
    category: 'Engagement',
    description: 'Run giveaways in chat. Viewers type the keyword to enter; subscribers can get extra luck. Optionally costs loyalty points to enter.',
    commands: ['!giveaway start [keyword] (mods)', '!giveaway draw (mods)', '!giveaway end (mods)', '!join'],
    defaults: { keyword: '!join', subLuck: 2, entryCost: 0, announce: '🎁 Giveaway started! Type {keyword} to enter.', winner: '🎉 Congratulations {user}, you won the giveaway! ({entries} entered)' },
    settings: [
      { key: 'keyword', label: 'Default keyword to enter', type: 'text' },
      { key: 'subLuck', label: 'Subscriber luck (tickets per sub)', type: 'number' },
      { key: 'entryCost', label: 'Cost to enter (loyalty points, 0 = free)', type: 'number' },
      { key: 'announce', label: 'Start message', type: 'text', help: '{keyword}' },
      { key: 'winner', label: 'Winner message', type: 'text', help: '{user} {entries}' },
    ],
    onMessage(ctx, m) {
      const g = ctx.data.current;
      if (!g || !g.open) return;
      if (m.text.trim().toLowerCase().split(/\s+/)[0] !== g.keyword.toLowerCase()) return;
      if (g.entries[m.login]) return;
      const cost = ctx.settings.entryCost;
      if (cost > 0) {
        if (!ctx.points.enabled) return;
        if (ctx.points.get(m.login) < cost) { ctx.reply(m, 'You need ' + cost + ' ' + ctx.points.currency + ' to enter.'); return; }
        ctx.points.add(m.login, -cost);
      }
      g.entries[m.login] = { name: m.displayName, tickets: m.isSub ? Math.max(1, ctx.settings.subLuck) : 1 };
      ctx.save();
    },
    onCommand(ctx, name, args, m) {
      if (name !== 'giveaway' && name !== 'ga') return false;
      if (!ctx.isMod(m)) return true;
      const sub = (args[0] || '').toLowerCase();
      const d = ctx.data;
      if (sub === 'start' || sub === 'open') {
        const keyword = args[1] || ctx.settings.keyword;
        d.current = { open: true, keyword, entries: {}, started: Date.now() };
        ctx.save();
        ctx.say(ctx.fill(ctx.settings.announce, { keyword }));
      } else if (sub === 'close' || sub === 'stop') {
        if (d.current) { d.current.open = false; ctx.save(); }
        ctx.say('Giveaway entries are closed. ' + Object.keys((d.current || {}).entries || {}).length + ' entered.');
      } else if (sub === 'draw' || sub === 'pick') {
        const g = d.current;
        const list = g ? Object.entries(g.entries) : [];
        if (!list.length) { ctx.say('Nobody has entered yet.'); return true; }
        const pool = [];
        for (const [login, e] of list) for (let i = 0; i < e.tickets; i++) pool.push(login);
        const win = pool[rand(pool.length)];
        const name = g.entries[win].name;
        delete g.entries[win]; // drawing again picks someone else
        g.winners = (g.winners || []).concat(name);
        ctx.save();
        ctx.say(ctx.fill(ctx.settings.winner, { user: name, entries: list.length }));
      } else if (sub === 'end' || sub === 'cancel') {
        d.current = null;
        ctx.save();
        ctx.say('Giveaway ended.');
      } else if (sub === 'count') {
        ctx.say(Object.keys(((d.current || {}).entries) || {}).length + ' entries so far.');
      } else {
        ctx.reply(m, 'Usage: ' + ctx.prefix + 'giveaway start [keyword] | close | draw | end | count');
      }
      return true;
    },
  };

  // ---------------------------------------------------------------- Polls
  const polls = {
    id: 'polls',
    name: 'Chat polls',
    icon: '📊',
    category: 'Engagement',
    description: 'Quick polls in chat. Viewers vote by typing the option number. Results are posted when the poll ends (or after the time limit).',
    commands: ['!poll Question? | Option A | Option B (mods)', '!poll end (mods)', '1, 2, 3… to vote'],
    defaults: { duration: 120 },
    settings: [{ key: 'duration', label: 'Auto-end after (seconds, 0 = never)', type: 'number' }],
    onMessage(ctx, m) {
      const p = ctx.data.current;
      if (!p) return;
      const n = /^\s*(\d{1,2})\s*$/.exec(m.text);
      if (!n) return;
      const i = parseInt(n[1], 10) - 1;
      if (i < 0 || i >= p.options.length) return;
      p.votes[m.login] = i;
    },
    onTick(ctx) {
      const p = ctx.data.current;
      if (p && p.endsAt && Date.now() >= p.endsAt) endPoll(ctx);
    },
    onCommand(ctx, name, args, m) {
      if (name === 'vote') return false;
      if (name !== 'poll') return false;
      if (!ctx.isMod(m)) {
        const p = ctx.data.current;
        if (p) ctx.reply(m, '📊 ' + p.question + ' ' + p.options.map((o, i) => (i + 1) + ') ' + o).join(' '));
        return true;
      }
      const text = args.join(' ');
      if (/^(end|stop|close)$/i.test(text)) { endPoll(ctx); return true; }
      const parts = text.split('|').map((s) => s.trim()).filter(Boolean);
      if (parts.length < 3) { ctx.reply(m, 'Usage: ' + ctx.prefix + 'poll Question? | Option 1 | Option 2 …'); return true; }
      const dur = ctx.settings.duration;
      ctx.data.current = { question: parts[0], options: parts.slice(1, 10), votes: {}, endsAt: dur > 0 ? Date.now() + dur * 1000 : 0 };
      ctx.save();
      ctx.say('📊 POLL: ' + parts[0] + ' — ' + parts.slice(1, 10).map((o, i) => (i + 1) + ') ' + o).join('  ') + ' — type the number to vote!' + (dur > 0 ? ' (' + dur + 's)' : ''));
      return true;
    },
  };
  function endPoll(ctx) {
    const p = ctx.data.current;
    if (!p) return;
    const counts = p.options.map(() => 0);
    for (const v of Object.values(p.votes)) counts[v]++;
    const total = counts.reduce((a, b) => a + b, 0);
    const order = counts.map((c, i) => [c, i]).sort((a, b) => b[0] - a[0]);
    ctx.say('📊 Results for "' + p.question + '": ' + order.map(([c, i]) => p.options[i] + ' ' + (total ? Math.round((c / total) * 100) : 0) + '% (' + c + ')').join(' · ') + ' — ' + total + ' votes');
    ctx.data.last = { question: p.question, options: p.options, counts, ended: Date.now() };
    ctx.data.current = null;
    ctx.save();
  }

  // ---------------------------------------------------------------- Mini-games
  const games = {
    id: 'games',
    name: 'Mini-games',
    icon: '🎰',
    category: 'Fun',
    description: 'Gamble, slots and duels using loyalty points. Needs the Loyalty points module.',
    commands: ['!gamble amount|all', '!slots amount', '!duel user amount', '!accept'],
    defaults: { gambleChance: 45, maxBet: 10000, cooldown: 30, slotsCost: 10 },
    settings: [
      { key: 'gambleChance', label: 'Chance to win a gamble (%)', type: 'number' },
      { key: 'maxBet', label: 'Maximum bet', type: 'number' },
      { key: 'cooldown', label: 'Per-user cooldown (seconds)', type: 'number' },
    ],
    onCommand(ctx, name, args, m) {
      if (!['gamble', 'roulette', 'slots', 'duel', 'accept'].includes(name)) return false;
      if (!ctx.points.enabled) { ctx.reply(m, 'Turn on the Loyalty points module to play.'); return true; }
      const cur = ctx.points.currency;
      const bal = ctx.points.get(m.login);
      const bet = (s) => (String(s).toLowerCase() === 'all' ? Math.min(bal, ctx.settings.maxBet) : num(s));
      if (name === 'accept') {
        const duel = (ctx.data.duels || {})[m.login];
        if (!duel || Date.now() - duel.ts > 60000) { ctx.reply(m, 'Nobody has challenged you (or it expired).'); return true; }
        delete ctx.data.duels[m.login];
        if (ctx.points.get(duel.from) < duel.amount || bal < duel.amount) { ctx.say('Duel cancelled: someone can\'t afford it.'); return true; }
        const fromWins = Math.random() < 0.5;
        const winner = fromWins ? duel.fromName : m.displayName;
        const loser = fromWins ? m.login : duel.from;
        ctx.points.add(fromWins ? duel.from : m.login, duel.amount);
        ctx.points.add(loser, -duel.amount);
        ctx.say('⚔️ ' + duel.fromName + ' vs ' + m.displayName + ' … ' + winner + ' wins ' + duel.amount + ' ' + cur + '!');
        return true;
      }
      if (!ctx.cooldown('game', ctx.settings.cooldown, m, true)) return true;
      if (name === 'gamble' || name === 'roulette') {
        const n = bet(args[0]);
        if (!(n > 0)) { ctx.reply(m, 'Usage: ' + ctx.prefix + 'gamble amount (or all)'); return true; }
        if (n > ctx.settings.maxBet) { ctx.reply(m, 'Max bet is ' + ctx.settings.maxBet + '.'); return true; }
        if (n > bal) { ctx.reply(m, 'You only have ' + bal + ' ' + cur + '.'); return true; }
        const win = rand(100) < ctx.settings.gambleChance;
        ctx.points.add(m.login, win ? n : -n);
        ctx.reply(m, (win ? '🎲 You won ' + n : '🎲 You lost ' + n) + ' ' + cur + '! Now ' + ctx.points.get(m.login) + '.');
        return true;
      }
      if (name === 'slots') {
        const n = args[0] ? bet(args[0]) : ctx.settings.slotsCost;
        if (!(n > 0) || n > bal || n > ctx.settings.maxBet) { ctx.reply(m, 'You need ' + n + ' ' + cur + ' (max ' + ctx.settings.maxBet + ').'); return true; }
        const reel = ['🍒', '🍋', '🍇', '🔔', '💎', '7️⃣'];
        const r = [reel[rand(6)], reel[rand(6)], reel[rand(6)]];
        let mult = 0;
        if (r[0] === r[1] && r[1] === r[2]) mult = r[0] === '💎' ? 20 : r[0] === '7️⃣' ? 15 : 8;
        else if (r[0] === r[1] || r[1] === r[2] || r[0] === r[2]) mult = 2;
        ctx.points.add(m.login, n * mult - n);
        ctx.reply(m, '🎰 [ ' + r.join(' | ') + ' ] ' + (mult ? 'You win ' + n * mult + ' ' + cur + '!' : 'No luck this time.'));
        return true;
      }
      if (name === 'duel') {
        const to = clean(args[0]); const n = num(args[1]);
        if (!to || !(n > 0) || to === m.login) { ctx.reply(m, 'Usage: ' + ctx.prefix + 'duel user amount'); return true; }
        if (n > bal) { ctx.reply(m, 'You only have ' + bal + ' ' + cur + '.'); return true; }
        ctx.data.duels = ctx.data.duels || {};
        ctx.data.duels[to] = { from: m.login, fromName: m.displayName, amount: n, ts: Date.now() };
        ctx.say('⚔️ @' + to + ', ' + m.displayName + ' challenges you to a duel for ' + n + ' ' + cur + '! Type ' + ctx.prefix + 'accept within 60 seconds.');
        return true;
      }
      return false;
    },
  };

  // ---------------------------------------------------------------- Counters
  const counters = {
    id: 'counters',
    name: 'Counters',
    icon: '🔢',
    category: 'Utility',
    description: 'Count anything on stream: deaths, wins, fails. Viewers check the count; mods add or reset.',
    commands: ['!deaths', '!deaths +1 (mods)', '!deaths -1 (mods)', '!deaths reset (mods)', '!deaths set 5 (mods)'],
    defaults: { names: 'deaths, wins, fails', format: '{name}: {count}' },
    settings: [
      { key: 'names', label: 'Counter names (comma separated)', type: 'text', help: 'each becomes a command, e.g. deaths → !deaths' },
      { key: 'format', label: 'Message', type: 'text', help: '{name} {count}' },
    ],
    onCommand(ctx, name, args, m) {
      const names = String(ctx.settings.names).split(',').map((s) => s.trim().toLowerCase().replace(/^\W+/, '')).filter(Boolean);
      let target = name; let delta = 0;
      const short = /^(\w+?)(\+\+|--|\+|-)$/.exec(name); // !deaths+ / !deaths-
      if (short && names.includes(short[1])) { target = short[1]; delta = short[2][0] === '+' ? 1 : -1; }
      if (!names.includes(target)) return false;
      const d = ctx.data.counts = ctx.data.counts || {};
      const a = (args[0] || '').toLowerCase();
      if (!delta && /^[+-]\d*$/.test(a)) delta = a.length > 1 ? parseInt(a, 10) : (a === '+' ? 1 : -1);
      if (ctx.isMod(m)) {
        if (a === 'reset') d[target] = 0;
        else if (a === 'set' && Number.isFinite(num(args[1]))) d[target] = num(args[1]);
        else if (delta) d[target] = (d[target] || 0) + delta;
        if (a === 'reset' || a === 'set' || delta) ctx.save();
      } else if (!ctx.cooldown('counter:' + target, 5, m)) return true;
      ctx.say(ctx.fill(ctx.settings.format, { name: target.charAt(0).toUpperCase() + target.slice(1), count: d[target] || 0 }));
      return true;
    },
  };

  // ---------------------------------------------------------------- Auto-replies
  const autoreplies = {
    id: 'autoreplies',
    name: 'Auto-replies',
    icon: '💬',
    category: 'Utility',
    description: 'Reply automatically when a message contains certain words, e.g. "what game" → "We\'re playing {game}!". No command needed.',
    commands: [],
    defaults: { rules: 'what game => We are playing {game}! 🎮\nhow long => {channel} has been live for a while, check !uptime', cooldown: 60 },
    settings: [
      { key: 'rules', label: 'Rules: one per line as  words => reply', type: 'textarea', help: '{user} {game} {channel}' },
      { key: 'cooldown', label: 'Cooldown per rule (seconds)', type: 'number' },
    ],
    async onMessage(ctx, m) {
      if (m.text.startsWith(ctx.prefix)) return;
      const lower = m.text.toLowerCase();
      for (const line of String(ctx.settings.rules).split('\n')) {
        const i = line.indexOf('=>');
        if (i < 1) continue;
        const trigger = line.slice(0, i).trim().toLowerCase();
        const reply = line.slice(i + 2).trim();
        if (!trigger || !reply || !lower.includes(trigger)) continue;
        if (!ctx.cooldown('ar:' + trigger, ctx.settings.cooldown, m, false, true)) return;
        ctx.say(await ctx.render(reply, m));
        return;
      }
    },
  };

  // ---------------------------------------------------------------- Auto shout-out
  const autoshoutout = {
    id: 'autoshoutout',
    name: 'Auto shout-out',
    icon: '📣',
    category: 'Community',
    description: 'Automatically shout out your streamer friends the first time they chat during a stream.',
    commands: [],
    defaults: { streamers: '', message: '📣 Welcome {user}! Go give them a follow at {url} 💜' },
    settings: [
      { key: 'streamers', label: 'Streamers to shout out (comma separated usernames)', type: 'text' },
      { key: 'message', label: 'Message', type: 'text', help: '{user} {login} {url}' },
    ],
    onMessage(ctx, m) {
      const list = String(ctx.settings.streamers).toLowerCase().split(',').map((s) => s.trim().replace(/^@/, '')).filter(Boolean);
      if (!list.includes(m.login)) return;
      ctx.data.seen = ctx.data.seen || {};
      // Once per 8 hours ≈ once per stream.
      if (ctx.data.seen[m.login] && Date.now() - ctx.data.seen[m.login] < 8 * 3600 * 1000) return;
      ctx.data.seen[m.login] = Date.now();
      ctx.save();
      ctx.say(ctx.fill(ctx.settings.message, { user: m.displayName, login: m.login, url: ctx.channelUrl(m.login) }));
    },
  };

  // ---------------------------------------------------------------- Welcome
  const welcome = {
    id: 'welcome',
    name: 'Welcome back',
    icon: '👋',
    category: 'Community',
    description: 'Greet regulars when they say hello for the first time in a stream, and count how many streams they have chatted in.',
    commands: ['!visits'],
    defaults: { message: 'Welcome back {user}! That is stream #{visits} you have been in chat 💜', minVisits: 2 },
    settings: [
      { key: 'message', label: 'Greeting', type: 'text', help: '{user} {visits}' },
      { key: 'minVisits', label: 'Only greet from this visit on', type: 'number' },
    ],
    onMessage(ctx, m) {
      const v = ctx.data.visits = ctx.data.visits || {};
      const last = ctx.data.last = ctx.data.last || {};
      const now = Date.now();
      if (last[m.login] && now - last[m.login] < 8 * 3600 * 1000) { last[m.login] = now; return; }
      last[m.login] = now;
      v[m.login] = (v[m.login] || 0) + 1;
      ctx.save();
      if (v[m.login] >= ctx.settings.minVisits && !m.text.startsWith(ctx.prefix)) ctx.say(ctx.fill(ctx.settings.message, { user: m.displayName, visits: v[m.login] }));
    },
    onCommand(ctx, name, args, m) {
      if (name !== 'visits') return false;
      ctx.reply(m, 'You have chatted in ' + ((ctx.data.visits || {})[m.login] || 0) + ' streams. 💜');
      return true;
    },
  };

  const MODULES = [points, giveaway, polls, games, counters, autoreplies, autoshoutout, welcome];

  /** Public info for the Marketplace (no functions). */
  function catalog() {
    return MODULES.map((x) => ({
      id: x.id, name: x.name, icon: x.icon, category: x.category, description: x.description,
      commands: x.commands, defaults: x.defaults, settings: x.settings, requires: x.id === 'games' ? ['points'] : [],
    }));
  }

  const api = { MODULES, catalog, byId: (id) => MODULES.find((x) => x.id === id) };
  root.ChatPilotModules = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
