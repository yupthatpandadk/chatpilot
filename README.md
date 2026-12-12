# ChatPilot – a chat bot for Twitch

ChatPilot is a chat bot that any streamer can add to their channel by logging in with Twitch.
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
| **Own bot account** | Settings → Bot account → *Use my own bot account*. Switch back to the shared bot at any time. |

---

## Hosting the server (one time)

### 1. Create the shared bot's Twitch account
Sign up for a new Twitch account, for example `ChatPilotBot`. Turn on two-factor authentication: Twitch requires it for some bot features.

### 2. Register a Twitch app
1. Go to <https://dev.twitch.tv/console/apps> and choose **Register Your Application**.
2. Fill in the form:
   - **Name:** `ChatPilot` (it must be unique on Twitch; add something if it's taken)
   - **OAuth Redirect URL:** `https://YOUR-SERVER/auth/callback`. Fill this in after step 3, once you know the address.
   - **Category:** Chat Bot
   - **Client type:** Confidential
3. Copy the **Client ID**, then press **New Secret** and copy the **Client Secret**.

### 3. Deploy (Railway, about $5/month)
1. Go to <https://railway.com> and sign in with GitHub.
2. Choose **New Project → Deploy from GitHub repo → chatpilot**. Railway finds the `Dockerfile` by itself.
3. In the service, open **Settings → Networking → Generate Domain**. You get an address like `chatpilot-production.up.railway.app`.
4. Add a **Volume** with mount path `/data`. Without it, logins and settings are lost on every deploy.
5. Under **Variables**, add:

   | Variable | Value |
   |---|---|
   | `TWITCH_CLIENT_ID` | from step 2 |
   | `TWITCH_CLIENT_SECRET` | from step 2 |
   | `PUBLIC_URL` | `https://chatpilot-production.up.railway.app`, your domain from step 3.3 |
   | `ADMIN_LOGINS` | your own Twitch username; separate several with commas |

6. Go back to the Twitch app from step 2 and set its redirect URL to `https://chatpilot-production.up.railway.app/auth/callback`.

Any other host that runs Docker works the same way, for example Fly.io, a VPS or a home server. You need a public HTTPS address and a persistent `/data` folder.

### 4. Connect the shared bot
1. Open your server address and log in with **your own** Twitch account. This must be a name listed in `ADMIN_LOGINS`.
2. Go to **Settings → Admin: shared bot → Connect shared bot**.
3. Twitch asks you to log in. Sign in as **ChatPilotBot**.
   - Tip: do this in a private browser window, or log out of Twitch first, so Twitch doesn't sign you in as yourself automatically.

That's it. Any streamer can now open the site, log in and press **Start bot**.

### 5. Point the apps at your server
Put your address in `web/js/config.js`:
```js
window.CHATPILOT_SERVER = 'https://chatpilot-production.up.railway.app';
```
Commit and push. GitHub then rebuilds the Windows, Android and iOS apps so they open your server. The GitHub Pages copy of the site also forwards there.

---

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
