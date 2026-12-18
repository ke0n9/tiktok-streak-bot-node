<h1 align="center">🔥 TikTok Streak Bot</h1>

<p align="center">
  <b>Never lose a TikTok streak again.</b><br/>
  Daily streak messages on autopilot, lost-streak restore, and full remote control
  from Telegram — in pure Node.js with <b>zero npm dependencies</b>.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2018.17-339933?logo=node.js&logoColor=white" alt="Node.js">
  <img src="https://img.shields.io/badge/dependencies-0-2ea44f" alt="Zero dependencies">
  <img src="https://img.shields.io/badge/Telegram-remote%20control-26A5E4?logo=telegram&logoColor=white" alt="Telegram">
  <img src="https://img.shields.io/badge/Pterodactyl-ready-f5a623" alt="Pterodactyl ready">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  A Node.js port of <a href="https://github.com/theremila/tiktok-streak-bot">theremila/tiktok-streak-bot</a> (Python, MIT),
  rebuilt on native <code>fetch</code>, <code>crypto</code> and <code>http</code>.<br/>
  No <code>npm install</code>. No browser. No build step. Just <code>node index.js</code>.
</p>

---

## ✨ Features

| | |
|---|---|
| 🔥 **Streak autopilot** | Checks streak status and sends only when a streak actually needs maintenance |
| 🎯 **Target mode** | Fill `TARGET_USERS` to message exact usernames every cycle, regardless of streak status |
| 🔄 **Auto-restore** | Restores lost streaks automatically while restores are available |
| ⏰ **Daily scheduler** | Timezone-aware, 2-minute trigger window, exactly once per day |
| 🤖 **Telegram remote** | Admin-only commands: status, streaks, force-send, edit message/time/targets live |
| 🔔 **Notifications** | Every scheduled cycle reports its result straight to your Telegram |
| 🧠 **Protocol-accurate** | 64-bit IDs handled with BigInt; per-request ES256 ticket-guard / DPoP proofs |
| 🛡️ **Crash-resistant** | Network and session failures are logged and retried — the bot keeps running |

## 🚀 Quick start

**Requirements:** Node.js ≥ 18.17 (20 / 22 recommended). Nothing else.

1. Log in to TikTok on a desktop browser and open `https://www.tiktok.com/messages?lang=en`.
2. Export cookies with the **Cookie-Editor** extension (JSON array) → save as `data/cookies.json`.
   The `sessionid` cookie must be present.
3. Copy `data/config.example.json` → `data/config.json` and edit it.
4. Run it:

```bash
node index.js            # daily scheduler + Telegram control
node index.js --oneshot  # run a single cycle and exit
node index.js --force    # message every streak contact right now
npm test                 # 35 unit tests, still zero deps
```

## ⚙️ Configuration

```json
{
  "MESSAGE_TO_SEND": "🔥",
  "TARGET_USERS": ["bestie_username"],
  "TARGET_SEND_TIME_HM": [12, 0],
  "COOKIES_FILE": "cookies.json",
  "LOG_FILENAME": "data/tiktok_bot.log",
  "TEST_MODE": false,
  "TELEGRAM_BOT_TOKEN": "",
  "TELEGRAM_ADMIN_IDS": [],
  "TELEGRAM_NOTIFY": true
}
```

| Key | Meaning |
|---|---|
| `MESSAGE_TO_SEND` | Text sent to keep streaks alive |
| `TARGET_USERS` | Exact usernames (not display names). Empty = maintain **all** streak contacts |
| `TARGET_SEND_TIME_HM` | `[hour, minute]` daily send time, follows the process timezone (`TZ`) |
| `TEST_MODE` | `true` = run one cycle and exit |
| `TELEGRAM_*` | Telegram remote control (see below) |

## 🤖 Telegram control

1. Talk to **@BotFather** → `/newbot` → copy the token.
2. Set `TELEGRAM_BOT_TOKEN` (config file or panel variable), restart.
3. Send `/id` to your bot → put your User ID into `TELEGRAM_ADMIN_IDS` → restart.

| Command | What it does |
|---|---|
| `/status` | Account, session health, schedule, targets |
| `/streaks` | Live streak list with time left |
| `/run` | Run one cycle right now |
| `/force` | Message every streak contact right now |
| `/targets` `/add` `/del` | Manage `TARGET_USERS` |
| `/msg <text>` | Change the streak message |
| `/time HH:MM` | Change the daily send time |
| `/logs` | Last 15 log lines |
| `/id` | Show chat / user ID |

Changes made from Telegram apply instantly **and** persist to `data/config.json`.
Only whitelisted admin IDs are served — everyone else is silently ignored.

> **You:** `/streaks`
> **Bot:** Streak (2): `7412…567 — 42 days — active — 6h 12m left`

## 🖥️ Deploy on Pterodactyl

1. Use the **Node.js Generic** egg (`nodejs_20` / `nodejs_22` image).
2. Upload the repo contents to the server root (`index.js` visible in File Manager).
3. Startup command: `node index.js` — leave the install step empty.
4. Recommended variables:

| Variable | Example | Notes |
|---|---|---|
| `TZ` | `Asia/Jakarta` | Send time & logs. Some hosts default to another zone — override it here |
| `SERVER_PORT` | panel allocation | Optional tiny HTTP status endpoint |
| `RUN_ON_START` | `1` | Optional: run one cycle at boot |
| `TELEGRAM_BOT_TOKEN` | `123456:ABC…` | Alternative to the config file |
| `TELEGRAM_ADMIN_IDS` | `123,456` | Comma-separated |
| `TELEGRAM_NOTIFY` | `true` / `false` | Cycle result notifications |

No `TZ` variable in your egg? Add this as line 2 of `index.js`:
`process.env.TZ = 'Asia/Jakarta';`

## 🗂️ Project structure

```text
index.js            entry point: scheduler + logger + status server
src/protobuf.js     protobuf encode/decode (BigInt-safe)
src/signing.js      per-request ES256 proofs (dpop+jwt)
src/auth.js         cookies, session login, web params, HTTP client
src/config.js       config loading & validation
src/inbox.js        conversations + DM sending
src/streaks.js      streak status + restore
src/bot.js          cycle orchestration (anti-overlap lock)
src/telegram.js     Telegram remote (long polling)
test/               unit tests (node --test)
data/               your config + cookies (from .example)
```

## 🔐 Security

- **Never commit `data/cookies.json` or `data/config.json`** — they hold full account access and the bot token. `.gitignore` excludes them, but manual web uploads bypass it; only the `.example` files belong in this repo.
- Token leaked? `/revoke` in BotFather. Cookies leaked? Log out all TikTok sessions.
- Session expired → `/status` replies `bad session` → re-export fresh cookies.
- Run one instance per bot token.

## ⚠️ Disclaimer

This project automates a private TikTok API and may violate TikTok's Terms of Service.
Personal use only — one message per friend per day, never spam.
Any restriction on your account is your own responsibility.

## 🙏 Credits

Original Python project: [theremila/tiktok-streak-bot](https://github.com/theremila/tiktok-streak-bot) by **theremila**.
This Node.js port + Telegram control is released under the **MIT License** — see [LICENSE](LICENSE).
