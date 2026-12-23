'use strict';
const crypto = require('node:crypto');
const { Auth } = require('./auth');
const { signRequest } = require('./signing');
const { vi, ld, str, kv, pb, one, txt } = require('./protobuf');

const API = 'https://im-api-sg.tiktok.com';
const INIT = `${API}/v2/message/get_by_user_init`;
const SEND = `${API}/v1/message/send`;
const SKIP = ['rate', 'limit', 'banned', 'forbid', 'block', 'spam', 'risk', 'verify'];
const HDR = {
  'Content-Type': 'application/x-protobuf',
  Accept: 'application/x-protobuf',
  Referer: 'https://www.tiktok.com/messages',
};
const CONV_TTL_MS = 5 * 60 * 1000;
const CONV_REFRESH_GAP_MS = 60 * 1000;
const PROFILE_TTL_MS = 6 * 60 * 60 * 1000;
const now = () => Math.floor(Date.now() / 1000);
const REHYDRATION = /<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/;

class Inbox {
  constructor(auth) {
    this.auth = auth || new Auth();
    this.last = {};
    this.convs = {};
    this.context = null;
    this.loaded = false;
    this.loadedAt = 0;
    this.profileCache = new Map();
  }
  async _context() {
    if (this.context) return this.context;
    const r = await this.auth.client.get('https://www.tiktok.com/messages?lang=en', {
      headers: this.auth.headers({ Accept: 'text/html' }),
    });
    if (r.status < 200 || r.status >= 300) throw new Error(`messages page HTTP ${r.status}`);
    const m = r.text.match(REHYDRATION);
    if (!m) throw new Error('messages page context unavailable');
    const ctx = JSON.parse(m[1]).__DEFAULT_SCOPE__?.['webapp.app-context'] || {};
    if (typeof ctx.wid !== 'string' || !/^[0-9]+$/.test(ctx.wid)) throw new Error('messages page device ID unavailable');
    this.context = ctx;
    return ctx;
  }
  _params() {
    const params = { aid: '1988', version_code: '1.0.0', app_name: 'tiktok_web', device_platform: 'web_pc' };
    if (this.auth.cookies.msToken) params.msToken = this.auth.cookies.msToken;
    return params;
  }
  async profileInfo(username) {
    username = String(username).replace(/^@/, '');
    if (!/^[A-Za-z0-9._]{1,24}$/.test(username)) throw new Error('invalid username');
    const key = username.toLowerCase();
    const hit = this.profileCache.get(key);
    if (hit && Date.now() - hit.at < PROFILE_TTL_MS) return hit.info;
    const r = await this.auth.client.get(`https://www.tiktok.com/@${username}`);
    if (r.status < 200 || r.status >= 300) throw new Error(`profile HTTP ${r.status}`);
    const m = r.text.match(REHYDRATION);
    if (!m) throw new Error('profile data unavailable');
    const detail = JSON.parse(m[1]).__DEFAULT_SCOPE__?.['webapp.user-detail'] || {};
    const user = detail.userInfo?.user || {};
    const stats = detail.userInfo?.stats || {};
    const uid = String(user.id || '');
    if (String(user.uniqueId || '').toLowerCase() !== key || !/^[0-9]+$/.test(uid)) {
      throw new Error('profile does not match username');
    }
    const info = {
      uid,
      username: String(user.uniqueId || username),
      nickname: String(user.nickname || ''),
      signature: String(user.signature || ''),
      verified: !!user.verified,
      privateAccount: !!user.privateAccount,
      followers: Number(stats.followerCount || 0),
      following: Number(stats.followingCount || 0),
      hearts: Number(stats.heartCount || stats.heart || 0),
      videos: Number(stats.videoCount || 0),
    };
    this.profileCache.set(key, { info, at: Date.now() });
    return info;
  }
  async resolveUsername(username) {
    return (await this.profileInfo(username)).uid;
  }
  async _pack(cmd, field, body, guard) {
    const ctx = await this._context();
    const metadata = this.auth.params();
    delete metadata['X-Bogus'];
    delete metadata.msToken;
    Object.assign(metadata, {
      channel: 'web', device_id: ctx.wid,
      region: String(ctx.region || ''), priority_region: String(ctx.region || ''),
      referer: 'https://www.tiktok.com/messages', user_is_login: 'true', from_appID: '1988',
      user_agent: this.auth.base()['User-Agent'],
    });
    if (this.auth.cookies.msToken) metadata['Web-Sdk-Ms-Token'] = this.auth.cookies.msToken;
    if (guard) Object.assign(metadata, guard);
    const group = cmd === 100 && one(pb(body), 2) === 2n;
    return Buffer.concat([
      vi(1, cmd),
      vi(2, cmd === 100 ? (group ? 10014 : 10009) : 10002),
      str(3, '1.6.0'), str(4, ''), vi(5, 3), vi(6, group ? 1 : 0), str(7, ''),
      ld(8, ld(field, body)),
      str(9, ctx.wid), str(11, 'web'),
      ...Object.entries(metadata).map(([k, v]) => kv(15, k, v)),
      vi(18, 1),
    ]);
  }
  async load(force = false) {
    const fresh = this.loaded && (Date.now() - this.loadedAt < CONV_TTL_MS);
    if (fresh && !force) return this.convs;
    const r = await this.auth.client.post(INIT, {
      params: this._params(),
      content: await this._pack(203, 203, vi(1, 0)),
      headers: this.auth.headers(HDR),
    });
    if (r.status !== 200 || !r.content.length) return this.convs;
    try {
      const env = pb(r.content);
      const raw = one(env, 3);
      if (raw !== undefined && raw !== 0n && txt(one(env, 4)) !== 'OK') return this.convs;
      const p6 = one(env, 6);
      const inner = Buffer.isBuffer(p6) ? pb(p6) : {};
      const p203 = one(inner, 203);
      const list = Buffer.isBuffer(p203) ? pb(p203) : {};
      const out = {};
      for (const field of [2, 1]) {
        for (const chunk of list[field] || []) {
          if (!Buffer.isBuffer(chunk)) continue;
          const c = pb(chunk);
          const cid = txt(one(c, 1));
          if (!cid || cid in out) continue;
          const shortV = one(c, field === 2 ? 2 : 5);
          const typeV = one(c, field === 2 ? 3 : 2);
          out[cid] = {
            cid,
            short: typeof shortV === 'bigint' ? shortV : 0n,
            type: typeof typeV === 'bigint' && typeV !== 0n ? Number(typeV) : 1,
            ticket: 'deprecated',
          };
        }
      }
      this.convs = out;
      this.loaded = true;
      this.loadedAt = Date.now();
      return out;
    } catch { return this.convs; }
  }
  async _conv(peer, cid = '', ctype = 1) {
    peer = String(peer || ''); cid = String(cid || ''); ctype = Number(ctype || 1);
    const my = String(this.auth.user.id || '');
    if (ctype === 2 && cid) {
      await this.load();
      return this.convs[cid] || null;
    }
    await this.load();
    const want = [cid, `0:1:${peer}:${my}`, `0:1:${my}:${peer}`].filter(Boolean);
    for (const k of want) if (this.convs[k]) return this.convs[k];
    if (Date.now() - this.loadedAt >= CONV_REFRESH_GAP_MS) {
      await this.load(true);
      for (const k of want) if (this.convs[k]) return this.convs[k];
    }
    return null;
  }
  async send(peer, text, conversationId = '', convType = 1) {
    peer = String(peer || '');
    text = String(text || '').trim();
    if (!text) return { ok: false, code: -2, msg: 'empty', skip: false };
    if (!this.auth.user.id && !(await this.auth.login())) return { ok: false, code: -3, msg: 'login', skip: false };
    const ctype = Number(convType || 1);
    let cid = String(conversationId || '');
    if (ctype === 2 && !cid && /^[0-9]+$/.test(peer)) cid = peer;
    const info = await this._conv(peer, cid, ctype);
    if (!info) return { ok: false, code: -4, msg: 'no conv', skip: false };
    const mid = crypto.randomUUID();
    const content = JSON.stringify({ aweType: 0, text });
    const body = Buffer.concat([
      str(1, info.cid), vi(2, info.type), vi(3, info.short), str(4, content),
      kv(5, 's:client_message_id', mid), kv(5, 's:mentioned_users', ''),
      vi(6, 7), str(7, info.ticket), str(8, mid),
    ]);
    const [publicKey, proof] = signRequest(SEND);
    const guard = {
      'tt-ticket-guard-public-key': publicKey,
      'tt-ticket-guard-client-data': '',
      'tt-ticket-guard-version': '2',
      'tt-ticket-guard-iteration-version': '0',
      'tt-ticket-guard-web-version': '1',
    };
    const params = { ...this._params(), 'ztca-version': '1', 'ztca-dpop': proof };
    const remember = out => { this.last[peer || cid] = { at: now(), ...out, text }; return out; };
    let r;
    try {
      r = await this.auth.client.post(SEND, {
        params,
        content: await this._pack(100, 100, body, guard),
        headers: this.auth.headers({ ...HDR, ...guard }),
        followRedirects: false,
      });
    } catch {
      return remember({ ok: false, code: -1, msg: 'network error; delivery unknown', skip: false });
    }
    if (r.status === 401 || r.status === 403) return remember({ ok: false, code: -3, msg: 'login', skip: false });
    const details = { http_status: r.status, response_bytes: r.content.length };
    let env, raw, code, messageId = '';
    try {
      if (!r.content.length) throw new Error('empty response');
      env = pb(r.content);
      raw = one(env, 3);
      for (const field of [6, 8]) {
        const payload = one(env, field);
        if (!Buffer.isBuffer(payload)) continue;
        const responseBody = one(pb(payload), 100);
        if (!Buffer.isBuffer(responseBody)) continue;
        const cand = txt(one(pb(responseBody), 1));
        if (/^[0-9]+$/.test(cand) && BigInt(cand) > 0n) { messageId = cand; break; }
      }
      if (raw === undefined && messageId) raw = 0n;
      if (typeof raw !== 'bigint') throw new Error('missing or invalid IM status');
      code = Number(raw);
    } catch {
      return remember({
        ok: false, code: -7, msg: 'API response invalid', skip: false,
        reason: r.content.length ? 'invalid_acknowledgement' : 'empty_response', ...details,
      });
    }
    const msg = txt(one(env, 4)) || `http ${r.status}`;
    const skip = SKIP.some(x => msg.toLowerCase().includes(x)) || [2154, 3002325, 3002282].includes(code);
    return remember({
      ok: r.status === 200 && (code === 0 || code === 200) && !!messageId && !skip,
      code, msg, skip, ...details,
      message_id: messageId,
      reason: messageId ? 'acknowledged' : 'missing_message_id',
    });
  }
}
module.exports = { Inbox, INIT, SEND };
