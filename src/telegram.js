'use strict';
// Telegram remote control: Bot API long polling, zero npm dependencies.
// Only IDs listed in TELEGRAM_ADMIN_IDS may run commands.
const fs = require('node:fs');
const path = require('node:path');
const { left } = require('./streaks');

const API = 'https://api.telegram.org';
const CONFIG_PATH = path.join('data', 'config.json');
const HELP = [
  'Available commands:',
  '/status — account, session health, schedule',
  '/streaks — latest streak list',
  '/friends — list DM contacts',
  '/whois <username> — profile info',
  '/dm <username> <text> — send a one-off DM',
  '/run — run one cycle now',
  '/force — message every streak contact now',
  '/targets — show the TARGET_USERS list',
  '/add <username> — add a target',
  '/del <username> — remove a target',
  '/msg <text> — change the streak message',
  '/time HH:MM — change the daily send time',
  '/logs — last 15 log lines',
  '/id — show chat/user ID',
].join('\n');

function loadSettings(configPath = CONFIG_PATH) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  const env = k => String(process.env[k] ?? '').trim();
  const token = env('TELEGRAM_BOT_TOKEN') || (typeof raw.TELEGRAM_BOT_TOKEN === 'string' ? raw.TELEGRAM_BOT_TOKEN.trim() : '');
  let admins = raw.TELEGRAM_ADMIN_IDS;
  if (env('TELEGRAM_ADMIN_IDS')) admins = env('TELEGRAM_ADMIN_IDS').split(',');
  const ids = (Array.isArray(admins) ? admins : [])
    .map(v => Number(String(v).trim()))
    .filter(v => Number.isSafeInteger(v) && v !== 0);
  const notifyRaw = env('TELEGRAM_NOTIFY') || String(raw.TELEGRAM_NOTIFY ?? true);
  const notify = !/^(0|false|off|no)$/i.test(notifyRaw);
  return { token, admins: [...new Set(ids)], notify };
}

function patchConfig(patch, configPath = CONFIG_PATH) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  Object.assign(raw, patch);
  fs.mkdirSync(path.dirname(path.resolve(configPath)), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(raw, null, 2) + '\n', 'utf8');
}

const hhmm = t => `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;

class TelegramController {
  constructor({ token, admins = [], notify = true, bot, log = console, configPath = CONFIG_PATH }) {
    this.token = token;
    this.admins = admins;
    this.notify = notify;
    this.bot = bot;
    this.log = log;
    this.configPath = configPath;
    this.offset = 0;
    this.running = false;
    this.controllers = new Set();
    this.lastTask = Promise.resolve();
  }
  async call(method, payload = {}) {
    const ctrl = new AbortController();
    this.controllers.add(ctrl);
    const timer = setTimeout(() => ctrl.abort(), 40000);
    try {
      const res = await fetch(`${API}/bot${this.token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.description || `telegram ${method} failed`);
      return data.result;
    } finally {
      clearTimeout(timer);
      this.controllers.delete(ctrl);
    }
  }
  async send(chatId, text) {
    const chunks = String(text).match(/[\s\S]{1,3500}/g) || ['(empty)'];
    for (const chunk of chunks) {
      try { await this.call('sendMessage', { chat_id: chatId, text: chunk, disable_web_page_preview: true }); }
      catch (e) { this.log.error(`Telegram send: ${e.message}`); }
    }
  }
  async notifyAdmins(text) {
    if (!this.notify) return;
    for (const id of this.admins) await this.send(id, text);
  }
  isAdmin(message) {
    return this.admins.includes(message.from?.id) || this.admins.includes(message.chat?.id);
  }
  async handle(message) {
    const text = String(message.text || '').trim();
    if (!text.startsWith('/')) return;
    const chatId = message.chat.id;
    const [cmdRaw, ...rest] = text.split(/\s+/);
    const cmd = cmdRaw.split('@')[0].toLowerCase();
    const arg = rest.join(' ').trim();
    if (cmd === '/id') return this.send(chatId, `Chat ID: ${chatId}\nUser ID: ${message.from?.id ?? '?'}`);
    if (!this.isAdmin(message)) {
      if (cmd === '/help' || cmd === '/start') {
        return this.send(chatId, 'This bot is private. Get your ID with /id, then ask an admin to add it to TELEGRAM_ADMIN_IDS.');
      }
      return; // strangers are ignored silently
    }
    const bot = this.bot;
    const cfg = bot.config;
    switch (cmd) {
      case '/start':
      case '/help':
        return this.send(chatId, HELP);
      case '/status': {
        const sess = await bot.ready();
        const who = bot.auth.user.username || bot.auth.user.id || '?';
        return this.send(chatId, [
          `Account: @${who}`,
          `Session: ${sess || 'valid'}`,
          `Daily schedule: ${hhmm(cfg.targetSendTime)} (TZ=${process.env.TZ || 'server'})`,
          `Message: ${bot.msg}`,
          `Targets: ${cfg.targetUsers.length ? cfg.targetUsers.map(u => '@' + u).join(', ') : '(all streak contacts)'}`,
          `Cycle running: ${bot._busy ? 'yes' : 'no'}`,
        ].join('\n'));
      }
      case '/streaks': {
        try {
          const rows = await bot.streaks.fetch();
          if (!rows.length) return this.send(chatId, 'No active streaks.');
          const lines = rows.map(r =>
            `${r.is_group ? 'group ' : ''}${r.peer || r.id} — ${r.streak} days — ${r.status} — ${left(r.send_before || r.day_end)} left`);
          return this.send(chatId, `Streaks (${rows.length}):\n` + lines.join('\n'));
        } catch (e) { return this.send(chatId, `Failed to fetch streaks: ${e.message}`); }
      }
      case '/friends': {
        try {
          const convs = await bot.inbox.load();
          const entries = Object.values(convs);
          if (!entries.length) return this.send(chatId, 'No conversations found.');
          const my = String(bot.auth.user.id || '');
          const lines = entries.slice(0, 50).map(c => {
            let peer = '';
            if (c.cid.startsWith('0:1:')) {
              const p = c.cid.split(':');
              if (p.length >= 4) peer = p[2] === my ? p[3] : p[2];
            }
            const st = bot.streaks.rows[peer]?.streak;
            return `${peer || c.cid} — ${c.type === 2 ? 'group' : 'dm'}${st ? ` — ${st}d streak` : ''}`;
          });
          return this.send(chatId, `Conversations (${entries.length}):\n` + lines.join('\n'));
        } catch (e) { return this.send(chatId, `Failed to load conversations: ${e.message}`); }
      }
      case '/whois': {
        if (!arg) return this.send(chatId, 'Example: /whois username');
        try {
          const p = await bot.inbox.profileInfo(arg.split(/\s+/)[0]);
          return this.send(chatId, [
            `@${p.username} (${p.uid})`,
            `Nickname: ${p.nickname || '-'}`,
            `Followers: ${p.followers} | Following: ${p.following}`,
            `Hearts: ${p.hearts} | Videos: ${p.videos}`,
            `Verified: ${p.verified ? 'yes' : 'no'} | Private: ${p.privateAccount ? 'yes' : 'no'}`,
            p.signature ? `Bio: ${p.signature}` : null,
          ].filter(Boolean).join('\n'));
        } catch (e) { return this.send(chatId, `Lookup failed: ${e.message}`); }
      }
      case '/dm': {
        const sp = arg.indexOf(' ');
        const uname = sp === -1 ? '' : arg.slice(0, sp);
        const body = sp === -1 ? '' : arg.slice(sp + 1).trim();
        if (!uname || !body) return this.send(chatId, 'Example: /dm username hello there');
        try {
          const uid = await bot.inbox.resolveUsername(uname);
          const res = await bot.inbox.send(uid, body);
          if (res.ok) return this.send(chatId, `Delivered to @${uname} (id ${res.message_id}).`);
          if (res.code === -4) return this.send(chatId, `No existing conversation with @${uname} — open a chat with them once in the app first.`);
          return this.send(chatId, `Send failed: code=${res.code} msg=${res.msg}`);
        } catch (e) { return this.send(chatId, `Lookup failed: ${e.message}`); }
      }
      case '/run':
      case '/force': {
        if (bot._busy) return this.send(chatId, 'A cycle is already running, wait for it to finish.');
        const force = cmd === '/force';
        await this.send(chatId, force ? 'Force-sending to every streak contact...' : 'Running one cycle...');
        this.lastTask = (async () => {
          const notes = [];
          try {
            const count = await bot.runCycle(force, m => notes.push(m));
            await this.send(chatId, `Done: ${count} action(s).\n` + notes.slice(-12).join('\n'));
          } catch (e) { await this.send(chatId, `Cycle failed: ${e.message}`); }
        })();
        return;
      }
      case '/targets':
        return this.send(chatId, cfg.targetUsers.length
          ? 'Targets:\n' + cfg.targetUsers.map(u => '@' + u).join('\n')
          : 'TARGET_USERS is empty (maintain-all-streaks mode).');
      case '/add': {
        const u = arg.replace(/^@/, '').trim();
        if (!/^[A-Za-z0-9._]{1,24}$/.test(u)) return this.send(chatId, 'Invalid username. Example: /add friend_name');
        if (cfg.targetUsers.some(x => x.toLowerCase() === u.toLowerCase())) return this.send(chatId, `@${u} is already a target.`);
        cfg.targetUsers.push(u);
        patchConfig({ TARGET_USERS: cfg.targetUsers }, this.configPath);
        return this.send(chatId, `Added: @${u}`);
      }
      case '/del': {
        const u = arg.replace(/^@/, '').trim().toLowerCase();
        const before = cfg.targetUsers.length;
        cfg.targetUsers = cfg.targetUsers.filter(x => x.toLowerCase() !== u);
        if (cfg.targetUsers.length === before) return this.send(chatId, `@${u} is not in the target list.`);
        patchConfig({ TARGET_USERS: cfg.targetUsers }, this.configPath);
        return this.send(chatId, `Removed: @${u}`);
      }
      case '/msg': {
        if (!arg) return this.send(chatId, 'Example: /msg 🔥 keeping our streak alive');
        cfg.messageToSend = arg;
        bot.msg = arg;
        patchConfig({ MESSAGE_TO_SEND: arg }, this.configPath);
        return this.send(chatId, `Message changed: ${arg}`);
      }
      case '/time': {
        const m = arg.match(/^(\d{1,2}):(\d{2})$/);
        const h = m ? Number(m[1]) : NaN, mi = m ? Number(m[2]) : NaN;
        if (!m || h > 23 || mi > 59) return this.send(chatId, 'Wrong format. Example: /time 12:30');
        cfg.targetSendTime = { hour: h, minute: mi };
        patchConfig({ TARGET_SEND_TIME_HM: [h, mi] }, this.configPath);
        return this.send(chatId, `Daily schedule changed: ${hhmm(cfg.targetSendTime)} (TZ=${process.env.TZ || 'server'})`);
      }
      case '/logs': {
        try {
          const lines = fs.readFileSync(cfg.logFilename, 'utf8').trimEnd().split('\n');
          return this.send(chatId, lines.slice(-15).join('\n') || '(log empty)');
        } catch { return this.send(chatId, 'Log file not found yet.'); }
      }
      default:
        return this.send(chatId, 'Unknown command. Try /help');
    }
  }
  async start() {
    if (this.running) return;
    this.running = true;
    this.log.info(`Telegram control active (admins: ${this.admins.length ? this.admins.join(', ') : 'NOT SET — all commands will be rejected'})`);
    let backoff = 3000;
    while (this.running) {
      try {
        const updates = await this.call('getUpdates', { offset: this.offset, timeout: 25, allowed_updates: ['message'] });
        backoff = 3000;
        for (const u of updates) {
          this.offset = u.update_id + 1;
          if (!u.message) continue;
          try { await this.handle(u.message); }
          catch (e) { this.log.error(`Telegram handler: ${e.message}`); }
        }
      } catch (e) {
        if (!this.running) break;
        this.log.error(`Telegram polling: ${e.message}`);
        await new Promise(r => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 30000);
      }
    }
  }
  stop() {
    this.running = false;
    for (const c of this.controllers) c.abort();
  }
}
module.exports = { TelegramController, loadSettings, patchConfig };
