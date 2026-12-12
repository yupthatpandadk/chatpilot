# ChatPilot – a chat bot for Twitch

One bot, four ways to run it: a **website**, a **Windows app (.exe)**, an **Android app** and an **iOS app**.
They all share the same code (`web/`), so a feature added once shows up everywhere.

## What it does

| | |
|---|---|
| **Custom commands** | `!hello`, `!socials`… with variables: `{user}` `{touser}` `{args}` `{arg1}` `{count}` `{random:1-100}` `{pick:a\|b\|c}` `{randomchatter}` `{uptime}` `{game}` `{channel}`. Per-command permission level, global and per-user cooldowns, aliases. |
| **Built-in commands** | `!commands`, `!addcom`/`!editcom`/`!delcom` (mods), `!quote`/`!addquote`/`!delquote`, `!roll`, `!8ball`, `!uptime`, `!game`, `!so` (shout-out), `!permit`. Each can be switched off. |
| **Timers** | Scheduled messages that only post when chat is active. |
| **Moderation** | Banned words (or `/regex/`), link filter with allow-list and `!permit`, caps, symbol spam, long messages. Delete, timeout or ban. Mods/VIPs exempt. |
| **Alerts** | Chat messages for subs, resubs, gifted subs, gift bombs, raids, bits and first-time chatters. |
| **Dashboard** | Live chat with one-click delete / timeout / ban, send as the bot, stats and a bot log. |
| **Backup** | Export/import all settings as JSON to move between devices. |
| **24/7 mode** | `headless/run.js` runs the bot on any server or Raspberry Pi with Node 22+. |

## One-time Twitch setup (5 minutes)

Twitch needs every bot to log in through an app you register (it's free):

1. Go to <https://dev.twitch.tv/console/apps> → **Register Your Application**.
2. Name: anything (e.g. `ChatPilot-yourname`). Category: **Chat Bot**. Client type: **Public**.
3. **OAuth Redirect URLs** – add all that you'll use:
   - your website address, e.g. `https://yourname.github.io/chatpilot/` (exactly as it appears in the browser, with the trailing slash)
   - `http://localhost:17563` (Windows app)
   - `https://localhost` (Android app)
   - `http://localhost:8080/` (testing the website on your PC)
4. Copy the **Client ID**.
5. In ChatPilot: **Settings → Twitch app (Client ID)** → paste it, then **Log in with Twitch**.
6. Type your channel name, press **Start bot**.
7. For moderation features, make the bot account a moderator: type `/mod botaccountname` in your chat.
   (If the bot logs in as *your own* account, it already has broadcaster rights.)

> Tip: create a second Twitch account (e.g. `YourNameBot`) for the bot so its messages don't come from you.

**iPhone/iPad:** Twitch doesn't accept the iOS app's internal address as a login redirect, so log in on the website or Windows app, **Export settings**, and **Import settings** on the phone (or paste a token under the advanced section).

## Running each version

### Website
- Try it locally: `npm install` then `npm run web` → <http://localhost:8080>
- Host it anywhere that serves static files (GitHub Pages, Netlify, Cloudflare Pages…). Just upload the `web/` folder. The included GitHub workflow publishes it to GitHub Pages automatically.
- It installs as an app from the browser menu (PWA).

### Windows (.exe)
- `ChatPilot-1.0.0-portable.exe` runs without installing. Windows SmartScreen may warn because it isn't code-signed: **More info → Run anyway**.
- Closing the window keeps the bot running in the system tray. Right-click the tray icon → **Quit** to stop it.
- Build yourself: `npm install` then `npm run dist:win` (on Windows this also builds the installer `ChatPilot-1.0.0-setup.exe`).
- Dev mode: `npm run desktop`.

### Android
- Built by the GitHub workflow as `ChatPilot-android.apk`. Copy it to the phone and open it (allow "install unknown apps").
- Build yourself: install [Android Studio](https://developer.android.com/studio), then `npm install` and `npm run android` and press ▶ Run.
- For the Google Play Store you need a Play developer account and a signed release build (Android Studio → Build → Generate Signed Bundle).

### iOS
- Needs a Mac with Xcode: `npm install` then `npm run ios`, pick your iPhone, press ▶ Run (a free Apple ID works for your own device; App Store/TestFlight needs the $99/yr Apple Developer Program).
- The GitHub workflow builds an unsigned simulator build to prove it compiles; installing on a real iPhone always requires signing with your Apple account.

### 24/7 on a server
```
npm run headless -- path/to/chatpilot-yourchannel.json
```
Export the JSON from the app first. Add `SHOW_CHAT=1` to print chat. Use `pm2`, `systemd` or Docker to keep it running.

## Good to know
- **The bot runs where the app is open.** The website and phone apps only work while open (phones pause apps in the background). For an always-on bot, use the Windows app (tray) or the headless runner.
- Run only **one** copy at a time per channel or every reply is sent twice.
- Twitch login tokens last about 60 days. The bot warns you a week before; just log in again.
- Exported settings files contain the login token – don't share them.
- Settings are stored locally on each device (browser storage). Nothing is sent anywhere except to Twitch.

## Project layout
```
web/                 the app (HTML/CSS/JS, no build step) – used by every platform
  js/irc.js          Twitch chat connection (IRC over WebSocket, rate limiting, reconnect)
  js/helix.js        Twitch API calls (moderation, stream info, login URL)
  js/bot.js          the bot engine (commands, timers, moderation, alerts)
  js/app.js          the dashboard UI
desktop/             Windows app (Electron): window, tray, Twitch login popup
android/, ios/       native projects (Capacitor)
headless/            24/7 runner + local web server
tests/               automated tests (npm test)
.github/workflows/   builds the website, .exe, .apk and iOS on every push
```

ChatPilot is not affiliated with or endorsed by Twitch.
