<h1 align="center">🔥 TikTok Streak Bot</h1>

<p align="center">
  <b>Never lose a TikTok streak again.</b><br/>
  Daily streak messages on autopilot, lost-streak restore, and a fully interactive
  Telegram remote — in pure Node.js with <b>zero npm dependencies</b>.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2018.17-339933?logo=node.js&logoColor=white" alt="Node.js">
  <img src="https://img.shields.io/badge/dependencies-0-2ea44f" alt="Zero dependencies">
  <img src="https://img.shields.io/badge/Telegram-interactive%20remote-26A5E4?logo=telegram&logoColor=white" alt="Telegram">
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
| 🤖 **Telegram remote** | Admin-only commands; config edits from chat apply instantly and persist |
| 🎛️ **Interactive UI** | Command menu, persistent button keyboard, and inline chat buttons with confirmations |
| 👥 **Contacts & lookup** | `/friends` contact list, `/whois` profile cards, `/dm` one-off messages |
| 🔔 **Notifications** | Every scheduled cycle reports its result straight to your Telegram |
| ⚡ **Cached & lean** | Conversation cache (5 min TTL), profile cache (6 h TTL), anti-overlap cycle lock |
| 🧠 **Protocol-accurate** | 64-bit IDs handled with BigInt; per-request ES256 ticket-guard / DPoP proofs |
| 🛡️ **Crash-resistant** | Network and session failures are logged and retried with backoff — the bot keeps running |

## 🚀 Quick start

**Requirements:** Node.js ≥ 18.17 (20 / 22 recommended). Nothing else.

1. Log in to TikTok on a desktop browser and open `https://www.tiktok.com/messages?lang=en`.
2. Export cookies with the **Cookie-Editor** extension (JSON array) → save as `data/cookies.json`.
   The `sessionid` cookie must be present.
3. Copy `data/config.example.json` → `data/config.json` and edit it.
4. Run it:

```bash
node index.js            # daily scheduler + Telegram remote
node index.js --oneshot  # run a single cycle and exit
node index.js --force    # message every streak contact right now
npm test                 # 48 unit tests, still zero deps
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

## 🤖 Telegram remote

1. Talk to **@BotFather** → `/newbot` → copy the token.
2. Set `TELEGRAM_BOT_TOKEN` (config file or panel variable), restart.
3. Send `/id` to your bot → put your User ID into `TELEGRAM_ADMIN_IDS` → restart.

**Three layers of UI, all automatic:**

- **Command menu** — the bot registers its commands at startup, so the `/` menu beside
  the input field lists every command with a description.
- **Button keyboard** — `/menu` opens a persistent keyboard above the input
  (Status, Streaks, Friends, Run, Targets, Help). Tapping a button sends the command
  for you; `/hide` removes the keyboard.
- **Inline buttons** — replies carry action buttons (refresh, run, streaks, friends…).
  Starting the broadcast from a button asks for confirmation first
  (✅ Yes / ❌ Cancel); typing `/force` directly stays immediate.

| Command | What it does |
|---|---|
| `/status` | Account, session health, schedule, targets |
| `/streaks` | Live streak list with time left |
| `/friends` | DM contact list (with streak days when known) |
| `/whois <username>` | Profile card: followers, following, hearts, videos, bio |
| `/dm <username> <text>` | Send a one-off DM (existing conversation required) |
| `/run` | Run one cycle right now |
| `/force` | Message every streak contact right now |
| `/targets` `/add` `/del` | Manage `TARGET_USERS` |
| `/msg <text>` | Change the streak message |
| `/time HH:MM` | Change the daily send time |
| `/menu` `/hide` | Show / hide the persistent button keyboard |
| `/logs` | Last 15 log lines |
| `/id` | Show chat / user ID |
| `/help` | Command list |

Changes made from Telegram apply instantly **and** persist to `data/config.json`.
Only whitelisted admin IDs are served — everyone else is silently ignored.

> **You:** `/status`
> **Bot:** Account: @you · Session: valid · Daily schedule: 12:00 (TZ=Asia/Jakarta)
> **Buttons:** `🔄 Refresh` `▶️ Run` `🔥 Streaks` `👥 Friends` `⚠️ Force send…`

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
src/protobuf.js     protobuf wire encode/decode (BigInt-safe)
src/signing.js      per-request ES256 proofs (dpop+jwt)
src/auth.js         cookies, session login, web params, HTTP client
src/config.js       config loading & validation
src/inbox.js        conversations, DM sending, profile lookup + caches
src/streaks.js      streak status + restore
src/bot.js          cycle orchestration (anti-overlap lock)
src/telegram.js     Telegram remote: commands, keyboards, inline buttons
test/               unit tests (node --test)
data/               your config + cookies (created from .example)
```

## 🔐 Security

- **Never commit `data/cookies.json` or `data/config.json`.** They contain full account
  access and your bot token. `.gitignore` excludes them, but manual web uploads bypass
  `.gitignore` — only the `.example` files belong in this repo.
- Token leaked? `/revoke` it in BotFather. Cookies leaked? Log out all TikTok sessions.
- TikTok sessions expire — if `/status` reports `bad session`, re-export fresh cookies.
- Run **one instance per bot token** (two pollers fight over updates).

## ⚠️ Disclaimer

This project automates a private TikTok API and may violate TikTok's Terms of Service.
Use it on your own account, reasonably (one message per friend per day) — never for spam.
You are responsible for any restrictions on your account.

## 🙏 Credits

Original Python project: [theremila/tiktok-streak-bot](https://github.com/theremila/tiktok-streak-bot) by **theremila**.
This Node.js port + Telegram remote is released under the **MIT License** — see [LICENSE](LICENSE).
