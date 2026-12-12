// ChatPilot server – Marketplace: modules (code in web/js/modules.js) and content packs (JSON).
// Admins can add their own packs by dropping .json files into DATA_DIR/marketplace/.
'use strict';
const fs = require('fs');
const path = require('path');
const { catalog } = require('../web/js/modules.js');
const { uid, defaultConfig } = require('../web/js/bot.js');

function loadPacks(dataDir) {
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, 'marketplace', 'packs.json'), 'utf8'));
  const extraDir = path.join(dataDir, 'marketplace');
  if (fs.existsSync(extraDir)) {
    for (const f of fs.readdirSync(extraDir).filter((x) => x.endsWith('.json'))) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(extraDir, f), 'utf8'));
        for (const p of [].concat(data)) if (p && p.id && p.name) list.push(Object.assign({ category: 'Community', icon: '📦', custom: true }, p));
      } catch (e) { console.error('Marketplace: skipping', f, e.message); }
    }
  }
  return list;
}

function summary(p) {
  const parts = [];
  if (p.commands) parts.push(p.commands.length + ' commands');
  if (p.timers) parts.push(p.timers.length + ' timers');
  if (p.bannedWords) parts.push(p.bannedWords.length + ' blocked phrases');
  if (p.events) parts.push(Object.keys(p.events).length + ' alert messages');
  if (p.modules) parts.push(p.modules.length + ' modules');
  return parts.join(' · ');
}

function publicCatalog(packs) {
  return {
    modules: catalog(),
    packs: packs.map((p) => ({
      id: p.id, name: p.name, icon: p.icon, category: p.category, description: p.description, summary: summary(p),
      preview: (p.commands || []).map((c) => '!' + c.name).concat((p.timers || []).map((t) => t.name)).slice(0, 8),
      custom: !!p.custom,
    })),
  };
}

/** Install a pack into a channel config (mutates cfg). Returns a short message. */
function installPack(cfg, pack) {
  if (cfg.packs.some((x) => x.id === pack.id)) return 'Already installed';
  const rec = { id: pack.id, installed: Date.now() };
  let added = 0;
  for (const c of pack.commands || []) {
    if (cfg.commands.some((x) => x.name === c.name || (x.aliases || []).includes(c.name))) continue;
    cfg.commands.push({
      id: uid(), name: c.name, aliases: c.aliases || [], response: c.response, permission: c.permission || 'everyone',
      cooldown: c.cooldown != null ? c.cooldown : 5, userCooldown: c.userCooldown || 0, enabled: true, uses: 0, pack: pack.id,
    });
    added++;
  }
  for (const t of pack.timers || []) {
    cfg.timers.push({ id: uid(), name: t.name, message: t.message, interval: t.interval || 30, minLines: t.minLines || 5, enabled: true, pack: pack.id });
    added++;
  }
  if (pack.bannedWords) {
    const bw = cfg.moderation.bannedWords;
    rec.addedWords = pack.bannedWords.filter((w) => !bw.words.includes(w));
    bw.words = bw.words.concat(rec.addedWords);
    rec.prevBannedEnabled = bw.enabled;
    bw.enabled = true;
    cfg.moderation.enabled = true;
    added += rec.addedWords.length;
  }
  if (pack.moderation && pack.moderation.links) {
    rec.prevLinks = cfg.moderation.links.enabled;
    Object.assign(cfg.moderation.links, pack.moderation.links);
  }
  if (pack.events) {
    rec.prevEvents = {};
    for (const [k, msg] of Object.entries(pack.events)) {
      if (!cfg.events[k]) continue;
      rec.prevEvents[k] = cfg.events[k].message;
      cfg.events[k].message = msg;
      cfg.events[k].enabled = true;
      added++;
    }
  }
  if (pack.modules) {
    rec.enabledModules = [];
    for (const id of pack.modules) {
      const m = cfg.modules[id] = cfg.modules[id] || { enabled: false, settings: {} };
      if (!m.enabled) { m.enabled = true; rec.enabledModules.push(id); added++; }
    }
  }
  cfg.packs.push(rec);
  return 'Installed (' + added + ' items added)';
}

function uninstallPack(cfg, pack) {
  const rec = cfg.packs.find((x) => x.id === pack.id);
  if (!rec) return 'Not installed';
  cfg.commands = cfg.commands.filter((c) => c.pack !== pack.id);
  cfg.timers = cfg.timers.filter((t) => t.pack !== pack.id);
  if (rec.addedWords) {
    const bw = cfg.moderation.bannedWords;
    bw.words = bw.words.filter((w) => !rec.addedWords.includes(w));
    if (rec.prevBannedEnabled === false && !bw.words.length) bw.enabled = false;
  }
  if (rec.prevLinks === false) cfg.moderation.links.enabled = false;
  if (rec.prevEvents) for (const [k, msg] of Object.entries(rec.prevEvents)) if (cfg.events[k]) cfg.events[k].message = msg || defaultConfig().events[k].message;
  if (rec.enabledModules) for (const id of rec.enabledModules) if (cfg.modules[id]) cfg.modules[id].enabled = false;
  cfg.packs = cfg.packs.filter((x) => x.id !== pack.id);
  return 'Removed';
}

module.exports = { loadPacks, publicCatalog, installPack, uninstallPack };
