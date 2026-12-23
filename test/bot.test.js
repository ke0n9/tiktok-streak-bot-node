'use strict';
// Port dari tests/ versi Python + uji tambahan presisi ID 64-bit.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { vi, ld, str, pb, one, txt } = require('../src/protobuf');
const { signRequest } = require('../src/signing');
const { Auth } = require('../src/auth');
const { Inbox } = require('../src/inbox');
const { Streaks, row, left } = require('../src/streaks');
const { StreakBot } = require('../src/bot');
const { BotConfig } = require('../src/config');

const res = (content, status = 200, headers = {}) => {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content ?? '');
  return {
    status, content: buf, headers: new Headers(headers),
    get text() { return buf.toString('utf8'); },
    json() { return JSON.parse(buf.toString('utf8')); },
  };
};
const fakeAuth = (overrides = {}) => ({
  user: { id: 'owner' }, cookies: {},
  base: () => ({ 'User-Agent': 'test' }),
  params: () => ({}),
  headers(extra) { return { 'User-Agent': 'test', ...(extra || {}) }; },
  okSess: () => true,
  login: async () => true,
  client: { get: async () => res(''), post: async () => res('') },
  ...overrides,
});
const fakeInbox = (auth, conv = { cid: 'conversation', short: 1n, type: 1, ticket: 'ticket' }) => {
  const inbox = new Inbox(auth);
  inbox.context = { wid: '123', region: 'DE' };
  inbox._conv = async () => conv;
  return inbox;
};

test('signing: proof terikat request dan cocok dengan kunci ticket-guard', () => {
  const url = 'https://im-api-sg.tiktok.com/v1/message/send';
  const [pub, proof] = signRequest(url);
  const [h, p, s] = proof.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(claims.htm, 'POST');
  assert.equal(claims.htu, url);
  assert.ok(Number.isInteger(claims.iat));
  assert.ok(claims.jti);
  const jwk = header.jwk;
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  assert.deepEqual(Buffer.from(pub, 'base64'), point);
  const key = crypto.createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, format: 'jwk' });
  const raw = Buffer.from(s, 'base64url');
  assert.equal(raw.length, 64);
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, raw));
});

test('signing: kunci dan nonce baru untuk setiap proof', () => {
  const a = signRequest('https://im-api-sg.tiktok.com/v1/message/send');
  const b = signRequest('https://im-api-sg.tiktok.com/v1/message/send');
  assert.notEqual(a[0], b[0]);
  assert.notEqual(a[1], b[1]);
});

test('protokol: alur context -> inbox -> send bertanda tangan', async () => {
  const cid = '0:1:123:456';
  const sent = [];
  const auth = new Auth({ sessionid: 'test' });
  auth.user = { id: '456' };
  auth.client = {
    async get(url) {
      assert.ok(url.includes('/messages'));
      const context = { __DEFAULT_SCOPE__: { 'webapp.app-context': { wid: '987', region: 'DE' } } };
      return res(`<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(context)}</script>`);
    },
    async post(url, opts) {
      const envelope = pb(opts.content);
      assert.equal(txt(one(envelope, 9)), '987');
      assert.equal(one(envelope, 5), 3n);
      assert.equal(one(envelope, 18), 1n);
      const u = new URL(url);
      if (u.pathname.endsWith('get_by_user_init')) {
        const entry = Buffer.concat([str(1, cid), vi(2, 1), vi(5, 123456)]);
        return res(Buffer.concat([vi(3, 0), ld(6, ld(203, ld(1, entry)))]));
      }
      assert.equal(u.host, 'im-api-sg.tiktok.com');
      assert.equal(u.pathname, '/v1/message/send');
      assert.ok(opts.params['ztca-dpop']);
      assert.ok(!('X-Bogus' in opts.params));
      assert.equal(one(envelope, 2), 10009n);
      const metadata = {};
      for (const kvBuf of envelope[15]) { const m = pb(kvBuf); metadata[txt(one(m, 1))] = txt(one(m, 2)); }
      assert.equal(metadata['tt-ticket-guard-public-key'], opts.headers['tt-ticket-guard-public-key']);
      const body = pb(one(pb(one(envelope, 8)), 100));
      assert.equal(txt(one(body, 1)), cid);
      assert.equal(one(body, 3), 123456n);
      assert.deepEqual(JSON.parse(txt(one(body, 4))), { aweType: 0, text: 'test' });
      sent.push(url);
      return res(Buffer.concat([vi(3, 0), ld(6, ld(100, str(1, '999')))]));
    },
  };
  const result = await new Inbox(auth).send('123', 'test');
  assert.ok(result.ok);
  assert.equal(result.message_id, '999');
  assert.equal(sent.length, 1);
});

test('protokol: percakapan hilang tidak dikarang dan tidak dikirim', async () => {
  let posted = 0;
  const auth = fakeAuth({ client: { get: async () => res(''), post: async () => { posted++; return res(''); } } });
  const inbox = new Inbox(auth);
  inbox.load = async () => ({});
  const result = await inbox.send('123', 'test');
  assert.equal(result.ok, false);
  assert.equal(result.code, -4);
  assert.equal(posted, 0);
});

test('protokol: key kosong/terpotong ditolak', () => {
  assert.deepEqual(pb(Buffer.alloc(0)), {});
  for (const content of [Buffer.from([0x80]), Buffer.from([0x80, 0x80]), Buffer.concat([vi(3, 0), Buffer.from([0x80])])]) {
    assert.throws(() => pb(content), /truncated protobuf key/);
  }
});

const sendResponse = async (content, status = 200) => {
  const auth = fakeAuth({ client: { get: async () => res(''), post: async () => res(content, status) } });
  return fakeInbox(auth).send('peer', 'test');
};

test('respon: sukses eksplisit butuh message id', async () => {
  for (const code of [0, 200]) {
    const ack = ld(6, ld(100, str(1, '12345')));
    assert.ok((await sendResponse(Buffer.concat([vi(3, code), ack]))).ok);
    assert.equal((await sendResponse(vi(3, code))).ok, false);
  }
});

test('respon: status 0 implisit butuh envelope yang cocok', async () => {
  assert.ok((await sendResponse(ld(6, ld(100, str(1, '12345'))))).ok);
  const bad = [vi(1, 100), Buffer.concat([vi(1, 203), ld(6, Buffer.alloc(0))]), str(4, 'OK'),
    Buffer.concat([vi(1, 100), ld(6, ld(100, Buffer.alloc(0)))])];
  for (const content of bad) assert.equal((await sendResponse(content)).ok, false);
});

test('respon: message id numerik di envelope fallback', async () => {
  const result = await sendResponse(ld(8, ld(100, vi(1, 12345))));
  assert.ok(result.ok);
  assert.equal(result.message_id, '12345');
});

test('respon: acknowledgement rusak tidak diterima', async () => {
  const bad = [Buffer.alloc(0), Buffer.from('<html>OK</html>'), Buffer.from('{}'), Buffer.from([0x18]),
    Buffer.from([0x18, 0x80]), Buffer.from([0x22, 0x05, 0x4f, 0x4b]), Buffer.from([0x00]), Buffer.from([0x09]), str(3, '200')];
  for (const content of bad) {
    const result = await sendResponse(content);
    assert.equal(result.ok, false);
    assert.equal(result.code, -7);
    assert.equal(result.response_bytes, content.length);
    assert.ok(!String(result.msg).includes('test'));
  }
});

test('respon: teks OK tidak menimpa status error / HTTP error', async () => {
  assert.equal((await sendResponse(Buffer.concat([vi(3, 2154), str(4, 'OK')]))).ok, false);
  assert.equal((await sendResponse(vi(3, 0), 500)).ok, false);
});

const targetBot = (users, inbox, streaks) => {
  const bot = new StreakBot(new BotConfig({ targetUsers: users, messageToSend: 'test' }), fakeAuth({ user: { id: 'owner', username: 'owner' } }));
  bot.inbox = inbox;
  bot.streaks = streaks || { fetch: async () => { throw new Error('should not be called'); }, touch: () => {} };
  bot.sleep = async () => {};
  return bot;
};

test('target: status streak diabaikan untuk TARGET_USERS', async () => {
  const calls = [];
  let i = 0;
  const inbox = {
    resolveUsername: async () => ['123', '456'][i++],
    send: async (...args) => { calls.push(args); return { ok: true }; },
  };
  const bot = targetBot(['alice', 'bob'], inbox);
  assert.equal(await bot.runOneshot(() => {}), 2);
  assert.deepEqual(calls, [['123', 'test'], ['456', 'test']]);
});

test('target: gagal resolve tidak dikirim', async () => {
  let sent = 0;
  const inbox = { resolveUsername: async () => { throw new Error('profile mismatch'); }, send: async () => { sent++; return { ok: true }; } };
  const bot = targetBot(['alice'], inbox);
  assert.equal(await bot.runOneshot(() => {}), 0);
  assert.equal(sent, 0);
});

test('target: restriksi platform menghentikan dispatch', async () => {
  let sent = 0;
  const inbox = { resolveUsername: async () => '123', send: async () => { sent++; return { ok: false, skip: true, code: 2154 }; } };
  const bot = targetBot(['alice', 'bob'], inbox);
  assert.equal(await bot.runOneshot(() => {}), 0);
  assert.equal(sent, 1);
});

const profileInbox = (username, uid) => {
  const payload = { __DEFAULT_SCOPE__: { 'webapp.user-detail': { userInfo: { user: { uniqueId: username, id: uid } } } } };
  const auth = fakeAuth();
  let gets = 0;
  auth.client.get = async () => { gets++; return res(`<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(payload)}</script>`); };
  const inbox = new Inbox(auth);
  inbox.gets = () => gets;
  return inbox;
};

test('resolve: username cocok persis (case-insensitive), @ dilepas', async () => {
  assert.equal(await profileInbox('Alice', '123').resolveUsername('@alice'), '123');
});

test('resolve: profil tidak cocok ditolak', async () => {
  await assert.rejects(() => profileInbox('other', '123').resolveUsername('alice'));
});

test('resolve: username invalid ditolak tanpa request', async () => {
  const inbox = profileInbox('alice', '123');
  await assert.rejects(() => inbox.resolveUsername('../alice'));
  assert.equal(inbox.gets(), 0);
});

test('respon: kode sukses HTTP 200 protobuf diterima', async () => {
  const auth = fakeAuth({ client: { get: async () => res(''), post: async () => res(Buffer.concat([vi(3, 200), ld(6, ld(100, str(1, '12345')))])) } });
  const result = await fakeInbox(auth, { cid: 'conversation', short: 0n, type: 1, ticket: 'ticket' }).send('peer', 'test');
  assert.ok(result.ok);
  assert.equal(result.code, 200);
});

test('streak: uid 64-bit tetap presisi dan status dihitung benar', () => {
  const my = '456', peer = '7412345678901234567', at = 1800000000, dayEnd = at - 100;
  const mk = (myTs, peerTs) => Buffer.concat([
    ld(1, Buffer.concat([vi(1, BigInt(my)), vi(2, myTs)])),
    ld(1, Buffer.concat([vi(1, BigInt(peer)), vi(2, peerTs)])),
    vi(3, 5), vi(11, dayEnd), vi(15, at + 3600), vi(100, 1),
    str(101, `0:1:${peer}:${my}`),
  ]);
  const done = row(mk(at - 50, at - 60), my, at); // dua-duanya sudah kirim hari ini
  assert.equal(done.peer, peer);
  assert.equal(done.status, 'active');
  assert.equal(done.streak, 5);
  const peerPending = row(mk(at - 50, at - 200), my, at); // aku sudah, teman belum
  assert.equal(peerPending.status, 'waiting');
  const waiting = row(mk(at - 300, at - 50), my, at); // teman sudah, aku belum
  assert.equal(waiting.status, 'waiting');
  const s = new Streaks(fakeAuth());
  assert.equal(s.wants(done, at), false);
  assert.equal(s.wants(peerPending, at), false);
  assert.equal(s.nudge(peerPending, at), true);
  assert.equal(s.wants(waiting, at), true);
  assert.equal(s.nudge(waiting, at), false);
  s.rows = { [waiting.peer]: waiting };
  assert.deepEqual(s.due(at).map(d => d.acts), [['send']]);
});

test('streak: restore mengirim peer_user_id 64-bit tanpa kehilangan presisi', async () => {
  const peer = '7412345678901234567';
  let body = null;
  const auth = fakeAuth({
    client: {
      get: async () => res(''),
      post: async (url, opts) => { body = opts.content.toString(); return res(JSON.stringify({ status_code: 0 }), 200, { 'content-type': 'application/json' }); },
    },
  });
  const s = new Streaks(auth);
  s.rows = { [peer]: { id: peer, status: 'lost', is_group: false, restores: 1, restorable_before: 0 } };
  const result = await s.restore(peer);
  assert.ok(result.ok);
  assert.equal(body, `{"peer_user_id":${peer}}`);
  assert.equal(s.rows[peer].status, 'active');
});

test('util: format sisa waktu', () => {
  assert.equal(left(100, 100), 'NOW');
  assert.equal(left(100 + 90000, 100), '1d 1h');
  assert.equal(left(100 + 3700, 100), '1h 1m');
  assert.equal(left(100 + 65, 100), '1m 5s');
});

test('config: validasi dan dedupe saat load', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  const file = path.join(dir, 'config.json');
  const write = obj => fs.writeFileSync(file, JSON.stringify(obj));
  write({ TARGET_USERS: ['a', 'A', ' b '], TARGET_SEND_TIME_HM: [7, 30], MESSAGE_TO_SEND: 'hai' });
  const c = BotConfig.load(file);
  assert.deepEqual(c.targetUsers, ['a', 'b']);
  assert.deepEqual(c.targetSendTime, { hour: 7, minute: 30 });
  assert.equal(c.messageToSend, 'hai');
  write({ TARGET_SEND_TIME_HM: [25, 0] });
  assert.throws(() => BotConfig.load(file), /TARGET_SEND_TIME_HM/);
  write({ TEST_MODE: 'yes' });
  assert.throws(() => BotConfig.load(file), /TEST_MODE/);
  write({ TARGET_USERS: 'bukan-array' });
  assert.throws(() => BotConfig.load(file), /TARGET_USERS/);
  fs.rmSync(dir, { recursive: true, force: true });
});
test('profile: info parsed and cached across resolve + whois', async () => {
  const payload = { __DEFAULT_SCOPE__: { 'webapp.user-detail': { userInfo: {
    user: { uniqueId: 'Alice', id: '123', nickname: 'Al', signature: 'hi', verified: true, privateAccount: false },
    stats: { followerCount: 10, followingCount: 5, heartCount: 99, videoCount: 3 },
  } } } };
  let gets = 0;
  const auth = fakeAuth();
  auth.client.get = async () => { gets++; return res(`<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(payload)}</script>`); };
  const inbox = new Inbox(auth);
  const info = await inbox.profileInfo('@alice');
  assert.equal(info.uid, '123');
  assert.equal(info.followers, 10);
  assert.equal(info.hearts, 99);
  assert.equal(await inbox.resolveUsername('alice'), '123');
  assert.equal(gets, 1);
});
