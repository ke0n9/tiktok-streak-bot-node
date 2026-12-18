'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PASS_WEB = 'https://www.tiktok.com/passport/web/account/info/';
const PASS_API = 'https://api.tiktokv.com/passport/account/info/v2/';
const PAGE = 'https://www.tiktok.com/foryou';
const ROOT = path.resolve(__dirname, '..');

const COOKIES = {
  sessionid: 'TIKTOK_SESSIONID',
  sessionid_ss: 'TIKTOK_SESSIONID_SS',
  sid_tt: 'TIKTOK_SID_TT',
  sid_guard: 'TIKTOK_SID_GUARD',
  uid_tt: 'TIKTOK_UID_TT',
  uid_tt_ss: 'TIKTOK_UID_TT_SS',
  ttwid: 'TIKTOK_TTWID',
  msToken: 'TIKTOK_MSTOKEN',
  odin_tt: 'TIKTOK_ODIN_TT',
  multi_sids: 'TIKTOK_MULTI_SIDS',
  passport_csrf_token: 'TIKTOK_PASSPORT_CSRF_TOKEN',
  passport_csrf_token_default: 'TIKTOK_PASSPORT_CSRF_TOKEN_DEFAULT',
};
const KEYS = ['STREAK_MESSAGE', ...Object.values(COOKIES)];

const stripQ = s => s.replace(/^"+|"+$/g, '').replace(/^'+|'+$/g, '');
const env = (key, def = '') => String(process.env[key] ?? def).trim().replace(/^"+|"+$/g, '');
function asInt(key) {
  const raw = env(key);
  return raw && /^[+-]?\d+$/.test(raw) ? parseInt(raw, 10) : null;
}
function readEnvFile(p) {
  const out = {};
  if (!fs.existsSync(p)) return out;
  for (let line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const i = line.indexOf('=');
    let v = stripQ(line.slice(i + 1).trim());
    if (v.includes(' #')) v = v.split(' #')[0].trim();
    out[line.slice(0, i).trim()] = v;
  }
  return out;
}
const writeEnvFile = (p, data) => fs.writeFileSync(p, KEYS.map(k => `${k}=${data[k] ?? ''}`).join('\n') + '\n', 'utf8');
function jar(p) {
  try {
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!Array.isArray(data)) return {};
    const out = {};
    for (const it of data) if (it && COOKIES[it.name] && it.value != null) out[it.name] = String(it.value);
    return out;
  } catch { return {}; }
}
const isCookieArray = p => {
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(raw) && raw.length > 0 && raw[0] && typeof raw[0] === 'object' && 'name' in raw[0];
  } catch { return false; }
};
const globJson = dir => {
  try { return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => path.join(dir, f)); }
  catch { return []; }
};
const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };

function fillEnv(folder, cookiePath) {
  folder = folder || ROOT;
  const envPath = path.join(folder, '.env');
  const data = readEnvFile(envPath);
  if (!data.STREAK_MESSAGE) data.STREAK_MESSAGE = 'streak';
  if (!KEYS.some(k => k.startsWith('TIKTOK_') && !data[k])) return [data, false];
  let target = null;
  if (cookiePath) {
    const cp = String(cookiePath);
    if (path.isAbsolute(cp)) { if (isFile(cp)) target = cp; }
    else for (const base of [process.cwd(), folder, path.join(folder, 'data')]) {
      const p = path.join(base, cp);
      if (isFile(p)) { target = p; break; }
    }
  }
  if (!target) {
    const candidates = [
      path.join(folder, 'data', 'cookies.json'), path.join(folder, 'cookies.json'),
      path.join('data', 'cookies.json'), 'cookies.json',
      ...globJson(folder), ...globJson(path.join(folder, 'data')),
    ];
    for (const p of candidates) if (isFile(p) && isCookieArray(p)) { target = p; break; }
  }
  if (!target) return [data, false];
  const bag = jar(target);
  let changed = false;
  for (const [cname, ekey] of Object.entries(COOKIES)) {
    if (bag[cname] && !data[ekey]) { data[ekey] = bag[cname]; changed = true; }
  }
  if (changed && env('WRITE_ENV_FILE') === '1') writeEnvFile(envPath, data);
  return [data, changed];
}
function loadEnv(folder, cookiePath) {
  folder = folder || ROOT;
  const [data] = fillEnv(folder, cookiePath);
  Object.assign(data, readEnvFile(path.join(folder, '.env')));
  if (data.streak_message && !data.STREAK_MESSAGE) data.STREAK_MESSAGE = data.streak_message;
  for (const k of KEYS) {
    if (stripQ(String(process.env[k] ?? '').trim())) continue;
    const v = stripQ(String(data[k] ?? '').trim());
    if (v) process.env[k] = v;
  }
  return Object.fromEntries(KEYS.map(k => [k, env(k)]));
}
function jarEnv() {
  const out = {};
  for (const [cname, ekey] of Object.entries(COOKIES)) { const v = env(ekey); if (v) out[cname] = v; }
  return out;
}
const randomDid = () => '7' + Array.from({ length: 18 }, () => crypto.randomInt(10)).join('');

// Klien HTTP kecil di atas fetch bawaan Node (tanpa dependensi eksternal).
class HttpClient {
  constructor({ timeout = 30000, headers = {} } = {}) { this.timeout = timeout; this.headers = headers; }
  async request(method, url, { params, content, headers, followRedirects = true } = {}) {
    const u = new URL(url);
    if (params) for (const [k, v] of Object.entries(params)) u.searchParams.append(k, String(v));
    const res = await fetch(u, {
      method,
      headers: { ...this.headers, ...(headers || {}) },
      body: content,
      redirect: followRedirects ? 'follow' : 'manual',
      signal: AbortSignal.timeout(this.timeout),
    });
    const buf = Buffer.from(await res.arrayBuffer());
    return {
      status: res.status, headers: res.headers, content: buf,
      get text() { return buf.toString('utf8'); },
      json() { return JSON.parse(buf.toString('utf8')); },
    };
  }
  get(url, opts) { return this.request('GET', url, opts); }
  post(url, opts) { return this.request('POST', url, opts); }
}

class Auth {
  constructor(cookies) {
    this.cookies = Object.fromEntries(Object.entries(cookies || jarEnv()).filter(([, v]) => v));
    this.user = {};
    this.client = new HttpClient({ timeout: 30000, headers: this.base() });
  }
  base() {
    const h = {
      'User-Agent': UA,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      Referer: 'https://www.tiktok.com/',
      Origin: 'https://www.tiktok.com',
    };
    if (this.cookies.msToken) h['X-Ms-Token'] = this.cookies.msToken;
    return h;
  }
  cstr() { return Object.entries(this.cookies).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; '); }
  headers(extra) { return { ...this.base(), Cookie: this.cstr(), ...(extra || {}) }; }
  did() {
    const ttwid = this.cookies.ttwid || '';
    if (!ttwid) return randomDid();
    return ttwid.replace('1%7C', '').split('%7C')[0] || randomDid();
  }
  params(extra) {
    const base = {
      aid: '1988', app_language: 'en', app_name: 'tiktok_web', browser_language: 'en-US',
      browser_name: 'Mozilla', browser_online: 'true', browser_platform: 'Win32',
      browser_version: '5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      channel: 'tiktok_web', cookie_enabled: 'true', device_id: this.did(), device_platform: 'web_pc',
      focus_state: 'true', from_page: 'user', history_len: '4', is_fullscreen: 'false',
      is_page_visible: 'true', os: 'windows', priority_region: 'US', referer: '', region: 'US',
      screen_height: '1080', screen_width: '1920', tz_name: 'America/New_York', webcast_language: 'en',
    };
    if (this.cookies.msToken) base.msToken = this.cookies.msToken;
    if (extra) Object.assign(base, extra);
    const q = new URLSearchParams(Object.keys(base).sort().map(k => [k, String(base[k])])).toString();
    base['X-Bogus'] = crypto.createHash('md5').update(`${q}${Math.floor(Date.now() / 1000)}${UA}`).digest('hex').slice(0, 21);
    return base;
  }
  okSess() { return !!(this.cookies.sessionid || this.cookies.sid_tt); }
  async fromPass(url = PASS_API) {
    try {
      const r = await this.client.get(url, { params: { aid: '1459', app_name: 'tiktok_web' }, headers: this.headers() });
      const data = r.json().data || {};
      if (data.error_code || data.name === 'session_expired') return false;
      const uid = data.user_id_str || data.user_id;
      if (!uid && !data.username) return false;
      this.user = {
        id: uid ? String(uid) : '', username: data.username || '',
        nickname: data.screen_name || data.name || '', secUid: data.sec_user_id || '',
      };
      return true;
    } catch { return false; }
  }
  async fromPage() {
    try {
      const r = await this.client.get(PAGE, { headers: this.headers({ Accept: 'text/html' }) });
      const m = r.text.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application\/json">([\s\S]*?)<\/script>/);
      if (!m) return false;
      const user = JSON.parse(m[1]).__DEFAULT_SCOPE__?.['webapp.app-context']?.user;
      if (!user || typeof user !== 'object' || !user.uid) return false;
      this.user = {
        id: String(user.uid), username: user.uniqueId || '',
        nickname: user.nickName || user.nickname || '', secUid: user.secUid || '',
      };
      return true;
    } catch { return false; }
  }
  fromSids() {
    const mid = this.cookies.multi_sids || '';
    const uid = mid.includes('%3A') ? mid.split('%3A')[0] : mid.includes(':') ? mid.split(':')[0] : '';
    if (!/^[0-9]+$/.test(uid)) return false;
    this.user = { id: uid, username: '', nickname: '', secUid: '' };
    return true;
  }
  async login() {
    if (!this.okSess()) return false;
    if (await this.fromPass(PASS_API)) return true;
    if (await this.fromPass(PASS_WEB)) return true;
    if (await this.fromPage()) return true;
    return this.fromSids();
  }
}
function loadAuth({ folder, cookiePath } = {}) {
  loadEnv(folder, cookiePath);
  return new Auth(jarEnv());
}
module.exports = { Auth, HttpClient, loadAuth, loadEnv, jarEnv, env, asInt, UA, ROOT };
