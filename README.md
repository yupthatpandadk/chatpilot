# ChatPilot – a chat bot for Twitch and Kick

ChatPilot is a chat bot that any streamer can add to their channel by logging in with **Twitch** or **Kick**.
A **shared bot account** (for example `ChatPilotBot`) joins every channel, and streamers can connect **their own bot account** instead.

It has four ways in, all showing the same dashboard:
- **Website**, served by the ChatPilot server
- **Windows app** (.exe)
- **Android app**
- **iOS app**

The bot runs on the server 24/7, so it keeps working after the app or browser is closed.

## How it works

```
 Streamer ──logs in with Twitch──▶ ChatPilot server ──▶ Twitch chat of each enabled channel
 (website / Windows / phone)       • stores each channel's commands, timers, settings
                                   • runs the shared bot (or the streamer's own bot)
                                   • moderates using the streamer's own permissions
```

- The bot account's login lives only on the server, never in the apps.
- Moderation (deleting messages, timeouts, bans) uses the streamer's own permission, granted at login. The bot doesn't have to be a moderator for that. Making it a mod (`/mod chatpilotbot`) only lets it reply faster.

## Features

| | |
|---|---|
| **Custom commands** | `!hello`, `!socials` and so on, with variables: `{user}` `{touser}` `{args}` `{arg1}` `{count}` `{random:1-100}` `{pick:a\|b\|c}` `{randomchatter}` `{uptime}` `{game}` `{channel}`. Each command has a permission level, global and per-user cooldowns, and aliases. |
| **Built-in commands** | `!commands`, `!addcom`/`!editcom`/`!delcom` (mods), `!quote`/`!addquote`/`!delquote`, `!roll`, `!8ball`, `!uptime`, `!game`, `!so` (shout-out), `!permit`. You can switch off each one. |
| **Timers** | Scheduled messages. They only post when chat is active. |
| **Moderation** | Banned words (or `/regex/`), a link filter with an allow-list and `!permit`, caps, symbol spam and long messages. The bot can delete, time out or ban. Mods and VIPs are exempt. |
| **Alerts** | Chat messages for subs, resubs, gifted subs, gift bombs, raids, bits and first-time chatters. |
| **Dashboard** | Live chat with one-click delete, timeout and ban. You can also send messages as the bot and see stats and a bot log. |
| **Marketplace** | One-click modules (Loyalty points, Giveaways, Polls, Mini-games, Counters, Auto-replies, Auto shout-out, Welcome back) and content packs (command packs, timers, a scam shield and alert styles). |
| **Update Center** | Shows the installed version and what's new. The server checks GitHub for releases and installs updates with one click, or automatically. |
| **Kick** | Log in with Kick: the same features (commands, timers, moderation, alerts, Marketplace) plus Kick follower alerts. |
| **Own bot account** | Settings → Bot account → *Use my own bot account*. Switch back to the shared bot at any time. |

---

## Hosting the server (one time)

### 1. Create the shared bot's Twitch account
Sign up for a new Twitch account, for example `ChatPilotBot`. Turn on two-factor authentication: Twitch requires it for some bot features.

### 2. Register a Twitch app
1. Go to <https://dev.twitch.tv/console/apps> and choose **Register Your Application**.
2. Fill in the form:
   - **Name:** `ChatPilot` (it must be unique on Twitch; add something if it's taken)
   - **OAuth Redirect URL:** `https://YOUR-SERVER/auth/callback`. Twitch requires a value, so put in `http://localhost:3000/auth/callback` for now and change it in step 3.
   - **Category:** Chat Bot
   - **Client type:** Confidential
3. Copy the **Client ID**, then press **New Secret** and copy the **Client Secret**.

### 3. Run the server on Ubuntu (recommended)
This works on an Ubuntu 22.04+ PC, VM or Raspberry Pi. The machine has to stay on.

1. On the Ubuntu machine, run:
   ```
   curl -fsSL https://raw.githubusercontent.com/yupthatpandadk/chatpilot/main/scripts/ubuntu/install.sh | sudo bash
   ```
2. The installer:
   - installs Docker and Tailscale;
   - asks you to log in to Tailscale (a free account) and allow **Funnel**, which gives the server a free, permanent HTTPS address like `https://ubuntu-vm.tail1234.ts.net`;
   - shows that address and the redirect URL to put in your Twitch app (step 2);
   - asks for your Client ID, Client Secret and Twitch username;
   - starts ChatPilot.
3. ChatPilot restarts by itself after crashes and reboots. To update it, run the same command again; your settings and data are kept.

- See the logs: `sudo docker compose -f /opt/chatpilot/docker-compose.yml logs -f`
- Your data lives in `/opt/chatpilot/data`.

### 3b. Or: run the server on Windows
The PC has to stay on (and not sleep) for the bot to be online.

**a. Get a free permanent HTTPS address with Tailscale Funnel**
1. Install Tailscale from <https://tailscale.com/download> and sign in (free plan).
2. Open *Command Prompt* and run:
   ```
   tailscale funnel --bg 3000
   ```
   The first time, it prints a link to turn on Funnel for your account. Open it, allow it, then run the command again.
3. It prints your address, like `https://my-pc.tail1234.ts.net`. That is your **server address**. `--bg` keeps it running after restarts.

**b. Start ChatPilot**
1. Install **Node.js LTS** from <https://nodejs.org>.
2. Download `ChatPilot-Server.zip` from the [latest release](../../releases/latest) and unzip it, for example to `C:\ChatPilot`.
3. Double-click `scripts\windows\start-server.bat`. The first time, it opens a settings file. Fill it in and save it:

   | Setting | Value |
   |---|---|
   | `TWITCH_CLIENT_ID` | from step 2 |
   | `TWITCH_CLIENT_SECRET` | from step 2 |
   | `PUBLIC_URL` | your server address from step a, with no slash at the end |
   | `ADMIN_LOGINS` | your own Twitch username |

4. Double-click `start-server.bat` again. Leave the window open; you can minimise it. If the server ever crashes, the script restarts it.
5. Optional: double-click `scripts\windows\install-autostart.bat` to start the server automatically every time you log in to Windows.
6. In the Twitch app from step 2, set the redirect URL to `https://my-pc.tail1234.ts.net/auth/callback`, using your own address.

All channel data is stored in the `data` folder. To back up, copy that folder.

**A cloud host instead (about $5/month, no PC needed):** on Railway, Fly.io and similar hosts, deploy this repo (it has a `Dockerfile`), add a volume at `/data` and set the same four variables there.

### 4. Connect the shared bot
1. Open your server address and log in with **your own** Twitch account. This must be a name listed in `ADMIN_LOGINS`.
2. Go to **Settings → Admin: shared bot → Connect shared bot**.
3. Twitch asks you to log in. Sign in as **ChatPilotBot**.
   - Tip: do this in a private browser window, or log out of Twitch first, so Twitch doesn't sign you in as yourself automatically.

That's it. Any streamer can now open the site, log in and press **Start bot**.

### 4b. Adding Kick (optional)
On Kick, the shared bot is the account that owns the Kick app: messages sent "as the bot" appear under that account.
1. Create a Kick account for the bot, for example `ChatPilotBot`.
2. Logged in as that account, go to <https://kick.com/settings/developer> and create an app:
   - **Redirect URL:** `https://YOUR-SERVER/auth/kick/callback`
   - **Webhooks:** turn them **on**, with webhook URL `https://YOUR-SERVER/kick/webhook`
   - **Scopes:** `user:read`, `channel:read`, `chat:write`, `events:subscribe`, `moderation:ban`, `moderation:chat_message:manage`
3. Put the app's **Client ID** and **Client Secret** in `.env` as `KICK_CLIENT_ID` and `KICK_CLIENT_SECRET`. The Ubuntu installer asks for them; just run it again. Then restart the server.
4. The login page now shows **Log in with Kick**. To make a Kick account an admin, add it to `ADMIN_LOGINS` as `kick:theirname`.

How it works on Kick: Kick doesn't offer a chat connection for bots, so ChatPilot subscribes to each streamer's chat and events through Kick's webhooks and checks Kick's signature on every event. It replies through Kick's chat API. Moderation uses the streamer's own permission.

### 5. Point the apps at your server
Put your address in `web/js/config.js`:
```js
window.CHATPILOT_SERVER = 'https://my-pc.tail1234.ts.net';
```
Commit and push. GitHub then rebuilds the Windows, Android and iOS apps so they open your server. The GitHub Pages copy of the site also forwards there.

---

## Marketplace
- **Modules** are features you switch on per channel. Each has its own settings (Marketplace → Settings).
- **Content packs** add commands, timers, blocked phrases or alert messages. **Remove** takes out exactly what the pack added.
- **Your own packs (admins):** put a `.json` file in the server's `data/marketplace/` folder. Use the same format as `server/marketplace/packs.json`, then restart the server.

## Update Center and releases
- The server asks GitHub for the latest release every 30 minutes. To check a different repo, set `UPDATE_REPO`; to change the interval, set `UPDATE_CHECK_MINUTES`.
- When a newer version exists, every open dashboard gets a notice, and the **Updates** tab shows the release notes.
- Admins press **Install** or turn on **Install updates automatically**:
  - **Ubuntu installer:** a systemd unit (`chatpilot-update.path`) pulls the release and rebuilds the container.
  - **Windows** `start-server.bat`: downloads `ChatPilot-Server.zip` and restarts. Your `.env` file and `data` folder are kept.
- **To publish a new version:** raise `version` in `package.json` and add a `## vX.Y.Z` section to `CHANGELOG.md`, then push to `main`. GitHub builds everything and creates the release, and running servers see it within 30 minutes.

## The apps

The latest builds are on the [Releases page](../../releases/latest):
- **Windows:** `ChatPilot-*-setup.exe` (installer) or `ChatPilot-*-portable.exe` (runs without installing). Windows SmartScreen may warn because the app isn't code-signed; choose **More info → Run anyway**.
- **Android:** `ChatPilot-android.apk`. Open it on the phone and allow "install unknown apps". Putting the app on Google Play needs a Play developer account and a signed build: in Android Studio, choose **Build → Generate Signed Bundle**.
- **iOS:** this needs a Mac with Xcode. Run `npm install`, then `npm run ios`, pick your iPhone and press ▶. A free Apple ID works for your own device. The App Store and TestFlight need the Apple Developer Program ($99/year).

## Development

```
npm install
cp .env.example .env    # fill in your Twitch app; add http://localhost:3000/auth/callback as a redirect URL
npm run dev             # http://localhost:3000
npm test                # automated tests with a simulated Twitch
npm run desktop         # Windows app in dev mode
```

```
server/              the ChatPilot server (no npm dependencies)
  index.js           web server, Twitch login, API for the dashboard
  manager.js         one bot per channel; streams chat and logs to dashboards
  twitch.js          Twitch OAuth and automatic token refresh
  store.js           JSON-file storage in DATA_DIR
web/                 the dashboard plus the bot engine (shared by server and apps)
  js/bot.js          commands, timers, moderation, alerts
  js/irc.js          Twitch chat connection (rate limits, reconnects)
  js/helix.js        Twitch API calls
desktop/             Windows app (Electron)
android/, ios/       phone apps (Capacitor)
Dockerfile           server container
.github/workflows/   tests, builds and releases on every push
```

## Good to know
- Twitch allows about 20 bot logins every 10 seconds, so the server starts channels in batches. That is plenty for hundreds of channels. For thousands of channels, the shared bot should move to a single shared connection or to Twitch EventSub.
- Each channel's data is a JSON file in `/data/channels/`. To back up, copy the `/data` folder.
- If a streamer's Twitch login expires or is revoked, the dashboard asks them to log in again.

ChatPilot is not affiliated with or endorsed by Twitch.
