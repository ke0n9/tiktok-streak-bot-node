'use strict';
const fs = require('node:fs');
const { loadAuth, env } = require('./auth');
const { BotConfig } = require('./config');
const { Streaks, SEND, RESTORE, NUDGE } = require('./streaks');
const { Inbox } = require('./inbox');

class StreakBot {
  constructor(config, auth) {
    this.config = config || (fs.existsSync('data/config.json') ? BotConfig.load() : new BotConfig());
    this.auth = auth || loadAuth({ cookiePath: this.config.cookiesFile });
    this.streaks = new Streaks(this.auth);
    this.inbox = new Inbox(this.auth);
    this.msg = this.config.messageToSend || env('STREAK_MESSAGE', '🔥');
    this.sleep = ms => new Promise(r => setTimeout(r, ms));
    this._busy = false; // kunci: scheduler & Telegram tidak boleh jalan bersamaan
  }
  async ready() {
    if (!this.auth.okSess()) return 'no session';
    if (!(await this.auth.login())) return 'bad session';
    return '';
  }
  async sendTargets(note) {
    let accepted = 0;
    for (const username of this.config.targetUsers) {
      let result;
      try {
        const uid = await this.inbox.resolveUsername(username);
        result = await this.inbox.send(uid, this.msg);
      } catch {
        note(`Could not resolve/send @${username}; not retried.`);
        await this.sleep(1500);
        continue;
      }
      if (result.ok) {
        accepted += 1;
        note(`API accepted message for @${username}`);
      } else {
        note(`Send failed for @${username}: code=${result.code} http=${result.http_status} bytes=${result.response_bytes} reason=${result.reason ?? 'platform_response'}`);
      }
      if (result.skip || result.code === -3) {
        note('Dispatch stopped: platform restriction or expired session.');
        break;
      }
      await this.sleep(1500);
    }
    note(`Target dispatch completed: ${accepted}/${this.config.targetUsers.length} API accepted.`);
    return accepted;
  }
  async runOneshot(note = console.log, force = false) {
    const status = await this.ready();
    if (status) { note(`Authentication failed: ${status}`); return 0; }
    const who = this.auth.user.username || this.auth.user.id || '?';
    note(`Authenticated as @${who}`);
    if (this.config.targetUsers.length) return this.sendTargets(note);

    let rows;
    try { rows = await this.streaks.fetch(); }
    catch (e) { note(`Failed to fetch streaks: ${e.message}`); return 0; }
    note(`Found ${rows.length} streak contact(s).`);

    if (force) {
      note(`Force dispatch enabled. Sending '${this.msg}' to all ${rows.length} streak contacts...`);
      let count = 0;
      for (const row of rows) {
        const uid = String(row.id || '');
        note(`Sending to ${uid} (${row.streak}d, status=${row.status})...`);
        let res;
        try { res = await this.inbox.send(uid, this.msg, row.conversation_id || '', row.conv_type || 1); }
        catch (e) { note(`✗ Delivery failed for ${uid}: ${e.message}`); await this.sleep(1500); continue; }
        if (res.ok) { note(`✓ Message delivered to ${uid}`); this.streaks.touch(uid); count += 1; }
        else note(`✗ Delivery failed for ${uid}: ${res.msg}`);
        await this.sleep(1500);
      }
      note(`Force dispatch completed: ${count}/${rows.length} messages delivered.`);
      return count;
    }

    const due = this.streaks.due();
    note(`${due.length} streak(s) require action right now.`);
    let count = 0;
    for (const item of due) {
      const row = item.row;
      const uid = String(row.id || '');
      for (const act of item.acts) {
        if (act === RESTORE) {
          note(`Restoring lost streak for ${uid}...`);
          const res = await this.streaks.restore(uid);
          if (res.ok) { note(`✓ Restored streak for ${uid}`); count += 1; }
          else note(`✗ Restore failed for ${uid}: ${res.msg}`);
        } else if (act === SEND || act === NUDGE) {
          const text = act === SEND ? this.msg : `${this.msg}?`;
          note(`Sending streak message (${act}) to ${uid}...`);
          let res;
          try { res = await this.inbox.send(uid, text, row.conversation_id || '', row.conv_type || 1); }
          catch (e) { note(`✗ Delivery failed for ${uid}: ${e.message}`); await this.sleep(1500); continue; }
          if (res.ok) { note(`✓ Message delivered to ${uid}`); this.streaks.touch(uid); count += 1; }
          else note(`✗ Delivery failed for ${uid}: ${res.msg}`);
        }
        await this.sleep(1500);
      }
    }
    note(`Streak cycle completed: ${count} actions performed.`);
    return count;
  }
  async runCycle(force = false, note) {
    const say = note ?? console.log;
    if (this._busy) { say('Cycle already running; request skipped.'); return 0; }
    this._busy = true;
    try { return await this.runOneshot(say, force); }
    finally { this._busy = false; }
  }
}
module.exports = { StreakBot };
