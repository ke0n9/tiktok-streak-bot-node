'use strict';
const { Auth, env, asInt } = require('./auth');
const { pbLenient, one, txt, num, bigStr, zig } = require('./protobuf');

const HOST = 'https://api.tiktokv.com';
const GET = `${HOST}/tiktok/v1/im/streaks/get`;
const RESTORE_URL = `${HOST}/tiktok/v1/im/streaks/restore`;
const ERRS = { 0: 'ok', 5: 'bad params', 200003: 'not mutual', 200008: 'unavailable', 200009: 'fail', 100013: 'fail', 100019: 'fail', 100024: 'blocked' };
const BAD = [200008, 200009, 100013, 100019, 100024];
const SEND = 'send', RESTORE = 'restore', NUDGE = 'nudge';
const now = () => Math.floor(Date.now() / 1000);

function asCode(val, def = -1) {
  if (val === null || val === undefined) return def;
  if (typeof val === 'bigint') return Number(val);
  if (typeof val === 'number') return Number.isFinite(val) ? Math.trunc(val) : def;
  if (typeof val === 'string' && /^[+-]?\d+$/.test(val.trim())) return parseInt(val, 10);
  return def;
}
function left(ts, at) {
  const secs = Math.trunc(ts || 0) - Math.trunc(at || now());
  if (secs <= 0) return 'NOW';
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m ${s}s`;
}
function pad() {
  const secs = asInt('WARN_SECS');
  if (secs !== null) return Math.max(0, secs);
  const hrs = asInt('WARN_HOURS');
  return hrs !== null ? Math.max(0, hrs * 3600) : 0;
}
function row(chunk, my = '', at) {
  at = Math.trunc(at || now());
  const m = pbLenient(chunk);
  const users = [];
  for (const raw of m[1] || []) {
    if (!Buffer.isBuffer(raw)) continue;
    const u = pbLenient(raw);
    users.push({ uid: bigStr(one(u, 1)), ts: num(u, 2) });
  }
  const streak = num(m, 3), before = num(m, 5), restores = num(m, 6), level = num(m, 7);
  const dayEnd = num(m, 11), dayNext = num(m, 12), sendBefore = num(m, 15);
  const ctype = num(m, 100), cid = txt(one(m, 101));
  let peer = '', myTs = 0, peerTs = 0;
  const stamps = [];
  for (const u of users) {
    const ts = Math.trunc(u.ts || 0);
    stamps.push(ts);
    if (u.uid === my) myTs = ts;
    else if (u.uid) { peer = u.uid; peerTs = ts; }
  }
  if (!peer && cid.startsWith('0:1:')) {
    const parts = cid.split(':');
    if (parts.length >= 4) peer = parts[2] === my ? parts[3] : parts[2];
  }
  const last = stamps.length ? Math.max(...stamps) : 0;
  const missed = !!(dayEnd && at >= dayEnd && last < dayEnd);
  let status, style, flame;
  if (missed && sendBefore && at >= sendBefore) [status, style, flame] = ['lost', 'red', false];
  else if (missed || (dayEnd && myTs < dayEnd && at >= dayEnd)) [status, style, flame] = ['waiting', 'yellow', false];
  else if (dayEnd && peerTs && peerTs < dayEnd && myTs >= dayEnd && at >= dayEnd) [status, style, flame] = ['waiting', 'yellow', false];
  else [status, style, flame] = ['active', 'orange', true];
  const isGroup = ctype === 2;
  const tzRaw = one(m, 9);
  return {
    id: isGroup && cid ? cid : peer,
    peer, is_group: isGroup, streak, level, status, style, flame,
    restores, restorable_before: before, send_before: sendBefore,
    day_end: dayEnd, day_next: dayNext,
    timezone: txt(one(m, 4)),
    tz_offset: Number(zig(typeof tzRaw === 'bigint' ? tzRaw : 0n)),
    conversation_id: cid, conv_type: ctype,
    my_ts: myTs, peer_ts: peerTs, last_ts: last, users, checked_at: at,
  };
}

class Streaks {
  constructor(auth) {
    this.auth = auth || new Auth();
    this.rows = {};
    this.blocked = {};
  }
  async fetch(groups = true) {
    if (!this.auth.user.id && !(await this.auth.login())) throw new Error('authentication failed');
    const my = String(this.auth.user.id || '');
    let r;
    try {
      r = await this.auth.client.get(GET, {
        params: this.auth.params(),
        headers: this.auth.headers({ Accept: 'application/x-protobuf,application/json', Referer: 'https://www.tiktok.com/messages' }),
      });
    } catch (e) { throw new Error(`network error: ${e.message}`); }
    if (r.status === 401 || r.status === 403) throw new Error('authentication failed');
    if (r.status !== 200) throw new Error(`streaks/get ${r.status}`);
    if (String(r.headers.get('content-type') || '').toLowerCase().includes('json')) {
      let data;
      try { data = r.json(); } catch (e) { throw new Error(`API response invalid: ${e.message}`); }
      throw new Error(data.status_msg || 'API response invalid');
    }
    if (!r.content.length) throw new Error('API response invalid: empty body');
    const best = {};
    for (const chunk of pbLenient(r.content)[1] || []) {
      if (!Buffer.isBuffer(chunk)) continue;
      const row_ = row(chunk, my);
      const uid = String(row_.id || '');
      if (!uid || row_.streak <= 0) continue;
      if (row_.conv_type === 2 && !groups) continue;
      const cur = best[uid];
      if (!cur || row_.streak >= cur.streak) best[uid] = row_;
    }
    for (const [uid, row_] of Object.entries(best)) {
      row_.restore_blocked = uid in this.blocked && row_.status === 'lost';
      if (uid in this.blocked && row_.status !== 'lost') delete this.blocked[uid];
    }
    this.rows = best;
    return this.list();
  }
  list() { return Object.values(this.rows).sort((a, b) => (b.streak || 0) - (a.streak || 0)); }
  dead() { return this.list().filter(r => r.status === 'lost'); }
  block(uid, code = 0) {
    uid = String(uid);
    this.blocked[uid] = { at: now(), code: asCode(code, 0) };
    if (this.rows[uid]) this.rows[uid].restore_blocked = true;
  }
  touch(uid, ts) {
    uid = String(uid);
    const row_ = this.rows[uid];
    if (!row_) return;
    const t = Math.trunc(ts || now());
    row_.my_ts = t;
    if (row_.day_end && row_.peer_ts >= row_.day_end) Object.assign(row_, { status: 'active', style: 'orange', flame: true });
    else if (row_.status !== 'lost') Object.assign(row_, { status: 'waiting', style: 'yellow', flame: false });
  }
  okRest(row_, at) {
    at = Math.trunc(at || now());
    if (!row_ || row_.status !== 'lost' || row_.is_group) return false;
    const uid = String(row_.id || '');
    if (uid in this.blocked || row_.restore_blocked) return false;
    if ((row_.restores || 0) <= 0) return false;
    const before = row_.restorable_before || 0;
    return !before || before > at;
  }
  async restore(uid) {
    uid = String(uid);
    const row_ = this.rows[uid] || {};
    if (row_.status !== 'lost') return { ok: false, code: -5, msg: 'not lost', id: uid };
    if (!/^[0-9]+$/.test(uid)) return { ok: false, code: -6, msg: 'API response invalid: bad uid', id: uid };
    let r;
    try {
      r = await this.auth.client.post(RESTORE_URL, {
        params: this.auth.params(),
        // Body ditulis manual agar peer_user_id 64-bit tidak kehilangan presisi.
        content: Buffer.from(`{"peer_user_id":${uid}}`),
        headers: this.auth.headers({ 'Content-Type': 'application/json', Referer: 'https://www.tiktok.com/messages' }),
      });
    } catch (e) { return { ok: false, code: -1, msg: `network error: ${e.message}`, id: uid }; }
    if (r.status === 401 || r.status === 403) return { ok: false, code: -3, msg: 'login', id: uid };
    let data;
    try { data = r.content.length ? r.json() : {}; } catch { return { ok: false, code: -7, msg: 'API response invalid', id: uid }; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, code: -7, msg: 'API response invalid', id: uid };
    const code = asCode(data.status_code, -1);
    const ok = code === 0;
    if (ok && this.rows[uid]) {
      Object.assign(this.rows[uid], { status: 'active', style: 'orange', flame: true, my_ts: now() });
      delete this.blocked[uid];
    } else if (BAD.includes(code)) this.block(uid, code);
    return { ok, code, msg: data.status_msg || ERRS[code] || `code ${code}`, id: uid };
  }
  wants(row_, at) {
    at = Math.trunc(at || now());
    if (!row_ || row_.status === 'lost') return false;
    const myTs = row_.my_ts || 0, dayEnd = row_.day_end || 0, sendBefore = row_.send_before || 0;
    if (dayEnd && myTs >= dayEnd) return false;
    if (row_.status === 'waiting') return true;
    const p = pad();
    if (sendBefore && at >= sendBefore - p) return true;
    return !!(dayEnd && at >= dayEnd - p && myTs < dayEnd);
  }
  nudge(row_, at) {
    at = Math.trunc(at || now());
    if (!row_ || row_.status === 'lost' || row_.is_group) return false;
    const myTs = row_.my_ts || 0, peerTs = row_.peer_ts || 0, dayEnd = row_.day_end || 0;
    const sendBefore = row_.send_before || dayEnd || 0;
    if (!myTs) return false;
    if (row_.status === 'waiting' && dayEnd && myTs >= dayEnd && peerTs < dayEnd) return true;
    if (!sendBefore) return false;
    return peerTs < myTs && at >= sendBefore - pad();
  }
  due(at) {
    at = Math.trunc(at || now());
    const out = [];
    for (const row_ of this.list()) {
      const acts = [];
      if (this.wants(row_, at)) acts.push(SEND);
      if (row_.status === 'lost' && this.okRest(row_, at)) acts.push(RESTORE);
      if (this.nudge(row_, at)) acts.push(NUDGE);
      if (acts.length) out.push({ row: row_, acts });
    }
    return out;
  }
}
module.exports = { Streaks, row, left, asCode, SEND, RESTORE, NUDGE, GET, RESTORE_URL };
