'use strict';
const fs = require('node:fs');
const path = require('node:path');

const CONFIG_PATH = path.join('data', 'config.json');
const DEFAULT_MESSAGE = '🔥';
const text = v => (typeof v === 'string' ? v : '');
function bool(v, name) {
  if (typeof v !== 'boolean') throw new Error(`${name} must be true or false`);
  return v;
}
function uniqueUsers(value) {
  if (!Array.isArray(value)) throw new Error('TARGET_USERS must be an array');
  const users = [], seen = new Set();
  for (const item of value) {
    const u = text(item).trim();
    const key = u.toLowerCase();
    if (u && !seen.has(key)) { seen.add(key); users.push(u); }
  }
  return users;
}
function parseTime(value) {
  if (!Array.isArray(value) || value.length !== 2) throw new Error('TARGET_SEND_TIME_HM must be [hour, minute]');
  const h = Number(value[0]), m = Number(value[1]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    throw new Error('TARGET_SEND_TIME_HM must be [hour, minute]');
  }
  return { hour: h, minute: m };
}
function resolvePath(value, configPath) {
  const p = text(value) || '.';
  if (path.isAbsolute(p)) return p;
  const parts = p.split(/[\\/]/).filter(Boolean);
  if (parts[0] === 'data') return p;
  return path.join(path.dirname(configPath), p);
}
function readJsonObject(p) {
  if (!fs.existsSync(p)) {
    const example = path.join(path.dirname(p), 'config.example.json');
    if (fs.existsSync(example)) p = example;
    else return {};
  }
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Configuration root must be a JSON object');
  return data;
}

class BotConfig {
  constructor(o = {}) {
    this.testMode = o.testMode ?? false;
    this.targetUsers = o.targetUsers ?? [];
    this.messageToSend = o.messageToSend || DEFAULT_MESSAGE;
    this.targetSendTime = o.targetSendTime ?? { hour: 12, minute: 0 };
    this.cookiesFile = o.cookiesFile ?? path.join('data', 'cookies.json');
    this.logFilename = o.logFilename ?? path.join('data', 'tiktok_bot.log');
  }
  static load(p = CONFIG_PATH) {
    const v = readJsonObject(p);
    return new BotConfig({
      testMode: bool(v.TEST_MODE ?? false, 'TEST_MODE'),
      targetUsers: uniqueUsers(v.TARGET_USERS ?? []),
      messageToSend: text(v.MESSAGE_TO_SEND) || DEFAULT_MESSAGE,
      targetSendTime: parseTime(v.TARGET_SEND_TIME_HM ?? [12, 0]),
      cookiesFile: resolvePath(v.COOKIES_FILE ?? 'cookies.json', p),
      logFilename: resolvePath(v.LOG_FILENAME ?? path.join('data', 'tiktok_bot.log'), p),
    });
  }
}
module.exports = { BotConfig, CONFIG_PATH };
