'use strict';
// Force timezone here if your host defaults to another zone (e.g. Europe/London).
// Delete this line (or change the value) if you prefer to follow the TZ env variable.
process.env.TZ = 'Asia/Jakarta';
// Entry point: daily scheduler + Telegram control + one-shot modes.
// Node.js >= 18.17, zero npm dependencies.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { BotConfig } = require('./src/config');
const { StreakBot } = require('./src/bot');
const { TelegramController, loadSettings } = require('./src/telegram');

function createLogger(logFile) {
  fs.mkdirSync(path.dirname(path.resolve(logFile)), { recursive: true });
  const stream = fs.createWriteStream(logFile, { flags: 'a' });
  stream.on('error', () => {}); // a log write failure must never kill the bot
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = () => {
    const d = new Date();
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())},${p(d.getMilliseconds(), 3)}`;
  };
  const write = (level, msg) => {
    const line = `${stamp()} - ${level} - ${msg}`;
    process.stdout.write(line + '\n');
    stream.write(line + '\n');
  };
  return {
    info: m => write('INFO', m),
    error: m => write('ERROR', m),
    close: () => stream.end(),
  };
}

function startStatusServer(bot, log, port) {
  const started = Date.now();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      uptime_s: Math.floor((Date.now() - started) / 1000),
      user: bot.auth.user.username || bot.auth.user.id || null,
      streaks: bot.streaks.list().length,
    }));
  });
  server.on('error', e => log.error(`Status server: ${e.message}`));
  server.listen(port, '0.0.0.0', () => log.info(`Status server listening on :${port}`));
  return server;
}

async function main() {
  let config;
  try { config = BotConfig.load(); }
  catch (e) {
    console.error(`ERROR - Invalid bot configuration: ${e.message}`);
    process.exitCode = 2;
    return;
  }
  const log = createLogger(config.logFilename);
  process.on('unhandledRejection', err => log.error(`Unhandled rejection: ${(err && err.stack) || err}`));
  process.on('uncaughtException', err => log.error(`Uncaught exception: ${(err && err.stack) || err}`));

  const bot = new StreakBot(config);
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const immediate = config.testMode || args.includes('--test') || args.includes('--oneshot') || force;

  if (immediate) {
    log.info('Running in immediate execution mode (--oneshot).');
    try { await bot.runCycle(force, log.info); }
    catch (e) { log.error(`Cycle failed: ${e.message}`); }
    log.close();
    return;
  }

  const port = Number(process.env.SERVER_PORT || process.env.PORT || 0);
  if (port > 0) startStatusServer(bot, log, port);

  // Optional Telegram control: enabled when TELEGRAM_BOT_TOKEN is set.
  const tgSettings = loadSettings();
  let tg = null;
  if (tgSettings.token) {
    tg = new TelegramController({ ...tgSettings, bot, log });
    tg.start().catch(e => log.error(`Telegram: ${e.message}`));
  }

  const hmNow = () => {
    const t = config.targetSendTime;
    return `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;
  };
  log.info(`Service running in scheduled mode. Daily target: ${hmNow()} (TZ=${process.env.TZ || 'system default'})`);

  if (process.env.RUN_ON_START === '1') {
    log.info('RUN_ON_START=1: executing one cycle now.');
    try {
      const n = await bot.runCycle(false, log.info);
      if (tg) await tg.notifyAdmins(`✅ Startup cycle finished: ${n} action(s).`);
    } catch (e) {
      log.error(`Startup cycle failed: ${e.message}`);
      if (tg) await tg.notifyAdmins(`❌ Startup cycle failed: ${e.message}`);
    }
  }

  let lastRunDate = null;
  let timer = null;
  const tick = async () => {
    const { hour, minute } = config.targetSendTime; // read each tick so /time applies live
    const now = new Date();
    const target = new Date(now); target.setHours(hour, minute, 0, 0);
    const windowEnd = new Date(target.getTime() + 2 * 60 * 1000);
    const dateKey = now.toDateString();
    if (now >= target && now < windowEnd && dateKey !== lastRunDate) {
      log.info('Scheduled target window reached. Executing cycle...');
      let summary;
      try {
        const n = await bot.runCycle(false, log.info);
        summary = `✅ Scheduled cycle finished: ${n} action(s).`;
      } catch (e) {
        log.error(`Unhandled error in scheduled cycle: ${e.message}`);
        summary = `❌ Scheduled cycle failed: ${e.message}`;
      } finally {
        lastRunDate = dateKey;
        log.info(`Cycle finished. Next scheduled trigger: tomorrow at ${hmNow()}`);
      }
      if (tg) await tg.notifyAdmins(summary);
    }
    const next = new Date(target);
    if (Date.now() >= next.getTime()) next.setDate(next.getDate() + 1);
    const secs = (next.getTime() - Date.now()) / 1000;
    timer = setTimeout(tick, (secs < 180 ? 5 : 60) * 1000);
  };

  const shutdown = () => {
    log.info('Shutdown signal received; stopping.');
    if (timer) clearTimeout(timer);
    if (tg) tg.stop();
    log.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  await tick();
}

main().catch(e => { console.error(`ERROR - ${e.message}`); process.exitCode = 1; });
