'use strict';
// Kontrol bot lewat Telegram: long polling Bot API, tanpa dependensi npm.
// Hanya ID di TELEGRAM_ADMIN_IDS yang boleh menjalankan perintah.
const fs = require('node:fs');
const path = require('node:path');
const { left } = require('./streaks');

const API = 'https://api.telegram.org';
const CONFIG_PATH = path.join('data', 'config.json');
const HELP = [
  'Perintah yang tersedia:',
  '/status — kondisi akun, sesi, dan jadwal',
  '/streaks — daftar streak terbaru',
  '/run — jalankan satu siklus sekarang',
  '/force — kirim pesan ke semua kontak streak sekarang',
  '/targets — lihat daftar TARGET_USERS',
  '/add <username> — tambah target',
  '/del <username> — hapus target',
  '/msg <teks> — ganti pesan streak',
  '/time HH:MM — ganti jam kirim harian',
  '/logs — 15 baris log terakhir',
  '/id — tampilkan ID chat/user',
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
      if (!data.ok) throw new Error(data.description || `telegram ${method} gagal`);
      return data.result;
    } finally {
      clearTimeout(timer);
      this.controllers.delete(ctrl);
    }
  }
  async send(chatId, text) {
    const chunks = String(text).match(/[\s\S]{1,3500}/g) || ['(kosong)'];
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
        return this.send(chatId, 'Bot ini privat. Cek ID kamu dengan /id, lalu minta admin menambahkannya ke TELEGRAM_ADMIN_IDS.');
      }
      return; // perintah orang asing diabaikan tanpa suara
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
          `Akun: @${who}`,
          `Sesi: ${sess || 'valid'}`,
          `Jadwal harian: ${hhmm(cfg.targetSendTime)} (TZ=${process.env.TZ || 'server'})`,
          `Pesan: ${bot.msg}`,
          `Target: ${cfg.targetUsers.length ? cfg.targetUsers.map(u => '@' + u).join(', ') : '(semua kontak streak)'}`,
          `Siklus berjalan: ${bot._busy ? 'ya' : 'tidak'}`,
        ].join('\n'));
      }
      case '/streaks': {
        try {
          const rows = await bot.streaks.fetch();
          if (!rows.length) return this.send(chatId, 'Tidak ada streak aktif.');
          const lines = rows.map(r =>
            `${r.is_group ? 'grup ' : ''}${r.peer || r.id} — ${r.streak} hari — ${r.status} — sisa ${left(r.send_before || r.day_end)}`);
          return this.send(chatId, `Streak (${rows.length}):\n` + lines.join('\n'));
        } catch (e) { return this.send(chatId, `Gagal ambil streak: ${e.message}`); }
      }
      case '/run':
      case '/force': {
        if (bot._busy) return this.send(chatId, 'Siklus sedang berjalan, tunggu selesai dulu.');
        const force = cmd === '/force';
        await this.send(chatId, force ? 'Menjalankan force send ke semua kontak streak...' : 'Menjalankan satu siklus...');
        this.lastTask = (async () => {
          const notes = [];
          try {
            const count = await bot.runCycle(force, m => notes.push(m));
            await this.send(chatId, `Selesai: ${count} aksi.\n` + notes.slice(-12).join('\n'));
          } catch (e) { await this.send(chatId, `Siklus gagal: ${e.message}`); }
        })();
        return;
      }
      case '/targets':
        return this.send(chatId, cfg.targetUsers.length
          ? 'Target:\n' + cfg.targetUsers.map(u => '@' + u).join('\n')
          : 'TARGET_USERS kosong (mode rawat semua streak).');
      case '/add': {
        const u = arg.replace(/^@/, '').trim();
        if (!/^[A-Za-z0-9._]{1,24}$/.test(u)) return this.send(chatId, 'Username tidak valid. Contoh: /add nama_teman');
        if (cfg.targetUsers.some(x => x.toLowerCase() === u.toLowerCase())) return this.send(chatId, `@${u} sudah ada di target.`);
        cfg.targetUsers.push(u);
        patchConfig({ TARGET_USERS: cfg.targetUsers }, this.configPath);
        return this.send(chatId, `Ditambahkan: @${u}`);
      }
      case '/del': {
        const u = arg.replace(/^@/, '').trim().toLowerCase();
        const before = cfg.targetUsers.length;
        cfg.targetUsers = cfg.targetUsers.filter(x => x.toLowerCase() !== u);
        if (cfg.targetUsers.length === before) return this.send(chatId, `@${u} tidak ada di target.`);
        patchConfig({ TARGET_USERS: cfg.targetUsers }, this.configPath);
        return this.send(chatId, `Dihapus: @${u}`);
      }
      case '/msg': {
        if (!arg) return this.send(chatId, 'Contoh: /msg 🔥 jaga streak ya');
        cfg.messageToSend = arg;
        bot.msg = arg;
        patchConfig({ MESSAGE_TO_SEND: arg }, this.configPath);
        return this.send(chatId, `Pesan diubah: ${arg}`);
      }
      case '/time': {
        const m = arg.match(/^(\d{1,2}):(\d{2})$/);
        const h = m ? Number(m[1]) : NaN, mi = m ? Number(m[2]) : NaN;
        if (!m || h > 23 || mi > 59) return this.send(chatId, 'Format salah. Contoh: /time 12:30');
        cfg.targetSendTime = { hour: h, minute: mi };
        patchConfig({ TARGET_SEND_TIME_HM: [h, mi] }, this.configPath);
        return this.send(chatId, `Jadwal harian diubah: ${hhmm(cfg.targetSendTime)} (TZ=${process.env.TZ || 'server'})`);
      }
      case '/logs': {
        try {
          const lines = fs.readFileSync(cfg.logFilename, 'utf8').trimEnd().split('\n');
          return this.send(chatId, lines.slice(-15).join('\n') || '(log kosong)');
        } catch { return this.send(chatId, 'Log belum ada.'); }
      }
      default:
        return this.send(chatId, 'Perintah tidak dikenal. Coba /help');
    }
  }
  async start() {
    if (this.running) return;
    this.running = true;
    this.log.info(`Telegram control aktif (admin: ${this.admins.length ? this.admins.join(', ') : 'BELUM DISET — semua perintah ditolak'})`);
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
