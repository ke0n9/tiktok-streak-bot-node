'use strict';
// Helper wire-format protobuf (port dari versi Python). Nilai varint = BigInt agar ID 64-bit tetap presisi.
const MASK64 = (1n << 64n) - 1n;

function vb(n) {
  let x = BigInt(n) & MASK64;
  const out = [];
  for (;;) {
    const b = Number(x & 0x7fn);
    x >>= 7n;
    out.push(x ? b | 0x80 : b);
    if (!x) return Buffer.from(out);
  }
}
const tag = (f, w) => vb((f << 3) | w);
const vi = (f, v) => Buffer.concat([tag(f, 0), vb(v)]);
function ld(f, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  return Buffer.concat([tag(f, 2), vb(buf.length), buf]);
}
const str = (f, s) => ld(f, Buffer.from(String(s), 'utf8'));
const kv = (f, k, v) => ld(f, Buffer.concat([str(1, k), str(2, v)]));

function readVar(buf, i, limit) {
  let n = 0n, s = 0n;
  while (i < buf.length) {
    const b = buf[i++];
    n |= BigInt(b & 0x7f) << s;
    if (!(b & 0x80)) return [n, i, b];
    s += 7n;
    if (s >= limit) return [null, i, b];
  }
  return [null, i, 0x80];
}

// Decoder ketat (untuk respons IM): rusak = lempar error, jangan pernah dianggap sukses.
function pb(buf) {
  const out = {};
  const push = (f, v) => (out[f] = out[f] || []).push(v);
  let i = 0;
  while (i < buf.length) {
    let key = 0n, shift = 0n, b = 0x80;
    while (i < buf.length) {
      b = buf[i++];
      key |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7n;
      if (shift >= 70n) throw new Error('oversized protobuf key');
    }
    if (b & 0x80) throw new Error('truncated protobuf key');
    const f = Number(key >> 3n), w = Number(key & 7n);
    if (f === 0) throw new Error('invalid protobuf field');
    if (w === 0) {
      let val = 0n; shift = 0n; b = 0x80;
      while (i < buf.length) {
        b = buf[i++];
        val |= BigInt(b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7n;
        if (shift >= 70n) throw new Error('oversized protobuf value');
      }
      if (b & 0x80) throw new Error('truncated protobuf value');
      push(f, val);
    } else if (w === 2) {
      let n = 0n; shift = 0n; b = 0x80;
      while (i < buf.length) {
        b = buf[i++];
        n |= BigInt(b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7n;
        if (shift >= 70n) throw new Error('oversized protobuf length');
      }
      const len = Number(n);
      if ((b & 0x80) || len > buf.length - i) throw new Error('truncated protobuf field');
      push(f, buf.subarray(i, i + len));
      i += len;
    } else if (w === 1) i += 8;
    else if (w === 5) i += 4;
    else throw new Error('unsupported protobuf wire type');
    if (i > buf.length) throw new Error('truncated protobuf fixed field');
  }
  return out;
}

// Decoder toleran (untuk daftar streak): data rusak cukup diabaikan.
function pbLenient(buf) {
  const out = {};
  const push = (f, v) => (out[f] = out[f] || []).push(v);
  let i = 0;
  while (i < buf.length) {
    const [key, j] = readVar(buf, i, 77n);
    if (key === null) break;
    const f = Number(key >> 3n), w = Number(key & 7n);
    i = j;
    if (w === 0) {
      const [v, k] = readVar(buf, i, 77n);
      if (v === null) break;
      push(f, v); i = k;
    } else if (w === 2) {
      const [n, k] = readVar(buf, i, 77n);
      if (n === null || k + Number(n) > buf.length) break;
      const len = Number(n);
      push(f, buf.subarray(k, k + len)); i = k + len;
    } else if (w === 1) i += 8;
    else if (w === 5) i += 4;
    else break;
    if (i > buf.length) break;
  }
  return out;
}

const one = (d, k, def) => { const vs = d && d[k]; return vs && vs.length ? vs[0] : def; };
function txt(v) {
  if (Buffer.isBuffer(v)) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(v); } catch { return ''; }
  }
  return v === null || v === undefined ? '' : String(v);
}
const num = (d, k, def = 0) => { const v = one(d, k); return typeof v === 'bigint' ? Number(v) : def; };
const bigStr = v => (typeof v === 'bigint' ? String(v) : '0');
const zig = n => (n > 0x7fffffffffffffffn ? n - (1n << 64n) : n);

module.exports = { vb, tag, vi, ld, str, kv, pb, pbLenient, one, txt, num, bigStr, zig };
