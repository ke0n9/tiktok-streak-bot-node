'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TelegramController, loadSettings, patchConfig } = require('../src/telegram');
const { BotConfig } = require('../src/config');
const { StreakBot } = require('../src/bot');

const tmpConfig = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tg-')), 'config.json');
const fakeAuth = () => ({
  user: { id: '1', username: 'owner' }, cookies: {},
  base: () => ({}), params: () => ({}), headers: () => ({}),
  okSess: () => true, login: async () => true,
  client: { get: async () => { throw new Error('no net'); }, post: async () => { throw new Error('no net'); } },
});
const makeBot = cfg => ({
  config: cfg || new BotConfig(),
  auth: { user: { username: 'owner' }, okSess: () => true },
  msg: '🔥',
  _busy: false,
  ready: async () => '',
  runCycle: async (force, note) => { note('ok'); return 1; },
  streaks: { fetch: async () => [{ id: '123', peer: '123', is_group: false, streak: 9, status: 'active', send_before: Math.floor(Date.now() / 1000) + 3600, day_end: 0 }] },
});
const makeTg = (bot, configPath, admins = [42]) => {
  const tg = new TelegramController({ token: 'x', admins, bot, log: { info() {}, error() {} }, configPath });
  tg.sent = [];
  tg.call = async (method, payload) => { tg.sent.push([method, payload]); return []; };
  return tg;
};
const msg = (text, from = 42, chat = 42) => ({ text, from: { id: from }, chat: { id: chat } });
const lastText = tg => tg.sent[tg.sent.length - 1][1].text;

test('settings: env overrides file, admins deduped', () => {
  const p = tmpConfig();
  fs.writeFileSync(p, JSON.stringify({ TELEGRAM_BOT_TOKEN: 'FILE', TELEGRAM_ADMIN_IDS: [7], TELEGRAM_NOTIFY: false }));
  process.env.TELEGRAM_BOT_TOKEN = 'ENV';
  process.env.TELEGRAM_ADMIN_IDS = '1, 2,2';
  const s = loadSettings(p);
  assert.equal(s.token, 'ENV');
  assert.deepEqual(s.admins, [1, 2]);
  assert.equal(s.notify, false); // TELEGRAM_NOTIFY env unset -> file value applies
  process.env.TELEGRAM_NOTIFY = '1';
  assert.equal(loadSettings(p).notify, true); // env set -> env wins over file
  delete process.env.TELEGRAM_NOTIFY;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_ADMIN_IDS;
  const f = loadSettings(p);
  assert.equal(f.token, 'FILE');
  assert.deepEqual(f.admins, [7]);
  assert.equal(f.notify, false);
});

test('patchConfig: merges and creates file', () => {
  const p = tmpConfig();
  patchConfig({ A: 1 }, p);
  patchConfig({ B: 2 }, p);
  assert.deepEqual(JSON.parse(fs.readFileSync(p, 'utf8')), { A: 1, B: 2 });
});

test('security: /id for everyone, other commands admin-only', async () => {
  const tg = makeTg(makeBot(), tmpConfig());
  await tg.handle(msg('/id', 999, 999));
  assert.ok(lastText(tg).includes('Chat ID: 999'));
  const before = tg.sent.length;
  await tg.handle(msg('/status', 999, 999));
  await tg.handle(msg('/force', 999, 999));
  assert.equal(tg.sent.length, before); // ignored silently
});

test('command: /add validates, dedupes, persists', async () => {
  const p = tmpConfig();
  const bot = makeBot();
  const tg = makeTg(bot, p);
  await tg.handle(msg('/add @Friend'));
  assert.deepEqual(bot.config.targetUsers, ['Friend']);
  assert.deepEqual(JSON.parse(fs.readFileSync(p, 'utf8')).TARGET_USERS, ['Friend']);
  await tg.handle(msg('/add friend'));
  assert.ok(lastText(tg).includes('already a target'));
  await tg.handle(msg('/add ../x'));
  assert.ok(lastText(tg).includes('Invalid username'));
  assert.equal(bot.config.targetUsers.length, 1);
});

test('command: /del removes a target', async () => {
  const p = tmpConfig();
  const bot = makeBot(new BotConfig({ targetUsers: ['alice', 'bob'] }));
  const tg = makeTg(bot, p);
  await tg.handle(msg('/del @Alice'));
  assert.deepEqual(bot.config.targetUsers, ['bob']);
  assert.deepEqual(JSON.parse(fs.readFileSync(p, 'utf8')).TARGET_USERS, ['bob']);
  await tg.handle(msg('/del charlie'));
  assert.ok(lastText(tg).includes('not in the target list'));
});

test('command: /msg changes message and persists', async () => {
  const p = tmpConfig();
  const bot = makeBot();
  const tg = makeTg(bot, p);
  await tg.handle(msg('/msg keep our streak alive'));
  assert.equal(bot.msg, 'keep our streak alive');
  assert.equal(bot.config.messageToSend, 'keep our streak alive');
  assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).MESSAGE_TO_SEND, 'keep our streak alive');
  await tg.handle(msg('/msg'));
  assert.ok(lastText(tg).includes('Example'));
});

test('command: /time validates and persists', async () => {
  const p = tmpConfig();
  const bot = makeBot();
  const tg = makeTg(bot, p);
  await tg.handle(msg('/time 7:30'));
  assert.deepEqual(bot.config.targetSendTime, { hour: 7, minute: 30 });
  assert.deepEqual(JSON.parse(fs.readFileSync(p, 'utf8')).TARGET_SEND_TIME_HM, [7, 30]);
  await tg.handle(msg('/time 25:00'));
  assert.ok(lastText(tg).includes('Wrong format'));
  await tg.handle(msg('/time abc'));
  assert.ok(lastText(tg).includes('Wrong format'));
});

test('command: /run runs a cycle and replies with result', async () => {
  const bot = makeBot();
  let called = 0;
  bot.runCycle = async (force, note) => { called++; assert.equal(force, false); note('ok'); return 3; };
  const tg = makeTg(bot, tmpConfig());
  await tg.handle(msg('/run'));
  await tg.lastTask;
  assert.equal(called, 1);
  assert.ok(lastText(tg).includes('Done: 3 action(s).'));
});

test('command: /force forwards force=true', async () => {
  const bot = makeBot();
  let sawForce = null;
  bot.runCycle = async (force, note) => { sawForce = force; return 0; };
  const tg = makeTg(bot, tmpConfig());
  await tg.handle(msg('/force'));
  await tg.lastTask;
  assert.equal(sawForce, true);
});

test('command: /run rejected while a cycle is running', async () => {
  const bot = makeBot();
  bot._busy = true;
  let called = 0;
  bot.runCycle = async () => { called++; return 0; };
  const tg = makeTg(bot, tmpConfig());
  await tg.handle(msg('/run'));
  assert.equal(called, 0);
  assert.ok(lastText(tg).includes('already running'));
});

test('command: /streaks shows the list', async () => {
  const tg = makeTg(makeBot(), tmpConfig());
  await tg.handle(msg('/streaks'));
  assert.ok(lastText(tg).includes('123 — 9 days — active'));
});

test('command: /status works', async () => {
  const tg = makeTg(makeBot(), tmpConfig());
  await tg.handle(msg('/status'));
  assert.ok(lastText(tg).includes('Session: valid'));
  assert.ok(lastText(tg).includes('Daily schedule: 12:00'));
});

test('send: long messages split, notify can be disabled', async () => {
  const tg = makeTg(makeBot(), tmpConfig(), [1, 2]);
  await tg.send(1, 'a'.repeat(8000));
  assert.equal(tg.sent.length, 3);
  tg.sent.length = 0;
  tg.notify = false;
  await tg.notifyAdmins('hi');
  assert.equal(tg.sent.length, 0);
  tg.notify = true;
  await tg.notifyAdmins('hi');
  assert.equal(tg.sent.length, 2);
});

test('lock: two cycles never run at once', async () => {
  const bot = new StreakBot(new BotConfig(), fakeAuth());
  let release;
  const gate = new Promise(r => { release = r; });
  bot.runOneshot = async () => { await gate; return 5; };
  const notes = [];
  const p1 = bot.runCycle(false, m => notes.push(m));
  const p2 = bot.runCycle(false, m => notes.push(m));
  assert.equal(await p2, 0);
  assert.ok(notes.some(n => n.includes('already running')));
  release();
  assert.equal(await p1, 5);
  assert.equal(bot._busy, false);
});
test('command: /whois prints profile card', async () => {
  const bot = makeBot();
  bot.inbox = { profileInfo: async () => ({ uid: '123', username: 'alice', nickname: 'Al', signature: '', verified: false, privateAccount: false, followers: 10, following: 5, hearts: 99, videos: 3 }) };
  const tg = makeTg(bot, tmpConfig());
  await tg.handle(msg('/whois alice'));
  assert.ok(lastText(tg).includes('@alice (123)'));
  assert.ok(lastText(tg).includes('Followers: 10'));
});

test('command: /dm sends one message', async () => {
  const bot = makeBot();
  const calls = [];
  bot.inbox = { resolveUsername: async () => '123', send: async (...a) => { calls.push(a); return { ok: true, message_id: '777' }; } };
  const tg = makeTg(bot, tmpConfig());
  await tg.handle(msg('/dm alice hello there'));
  assert.deepEqual(calls, [['123', 'hello there']]);
  assert.ok(lastText(tg).includes('Delivered to @alice'));
});

test('command: /friends lists conversations with streak days', async () => {
  const bot = makeBot();
  bot.auth = { user: { username: 'owner', id: '1' }, okSess: () => true };
  bot.inbox = { load: async () => ({
    '0:1:123:1': { cid: '0:1:123:1', type: 1, short: 1n },
    '0:1:1:456': { cid: '0:1:1:456', type: 1, short: 2n },
  }) };
  bot.streaks.rows = { '456': { streak: 7 } };
  const tg = makeTg(bot, tmpConfig());
  await tg.handle(msg('/friends'));
  assert.ok(lastText(tg).includes('123 — dm'));
  assert.ok(lastText(tg).includes('456 — dm — 7d streak'));
});
test('ui: /menu shows reply keyboard, /hide removes it', async () => {
  const tg = makeTg(makeBot(), tmpConfig());
  await tg.handle(msg('/menu'));
  assert.ok(Array.isArray(tg.sent[tg.sent.length - 1][1].reply_markup.keyboard));
  await tg.handle(msg('/hide'));
  assert.equal(tg.sent[tg.sent.length - 1][1].reply_markup.remove_keyboard, true);
});

test('ui: keyboard button label maps to its command', async () => {
  const tg = makeTg(makeBot(), tmpConfig());
  await tg.handle(msg('📊 Status'));
  assert.ok(lastText(tg).includes('Session: valid'));
});

test('ui: /status carries inline buttons incl. force confirmation', async () => {
  const tg = makeTg(makeBot(), tmpConfig());
  await tg.handle(msg('/status'));
  const mk = tg.sent[tg.sent.length - 1][1].reply_markup.inline_keyboard;
  assert.ok(mk.some(row => row.some(b => b.callback_data === 'force_ask')));
});

test('ui: force button asks confirmation, yes runs, no cancels', async () => {
  const bot = makeBot();
  let sawForce = null;
  bot.runCycle = async (force) => { sawForce = force; return 0; };
  const tg = makeTg(bot, tmpConfig());
  const cq = d => ({ id: '1', from: { id: 42 }, message: { chat: { id: 42 }, message_id: 9 }, data: d });
  await tg.handleCallback(cq('force_ask'));
  assert.ok(lastText(tg).includes('EVERY streak contact'));
  await tg.handleCallback(cq('force_no'));
  assert.ok(tg.sent.some(([m, p]) => m === 'editMessageText' && p.text === '❌ Cancelled.'));
  assert.equal(sawForce, null);
  await tg.handleCallback(cq('force_yes'));
  await tg.lastTask;
  assert.equal(sawForce, true);
});

test('ui: stranger callback is rejected', async () => {
  const tg = makeTg(makeBot(), tmpConfig());
  await tg.handleCallback({ id: '1', from: { id: 999 }, message: { chat: { id: 42 }, message_id: 9 }, data: 'run' });
  assert.equal(tg.sent.length, 1);
  assert.equal(tg.sent[0][0], 'answerCallbackQuery');
  assert.equal(tg.sent[0][1].text, 'Not authorized.');
});

test('ui: registerCommands publishes the command menu', async () => {
  const tg = makeTg(makeBot(), tmpConfig());
  await tg.registerCommands();
  assert.equal(tg.sent[0][0], 'setMyCommands');
  assert.ok(tg.sent[0][1].commands.length >= 10);
});
