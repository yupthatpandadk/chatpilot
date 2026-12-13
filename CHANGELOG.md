# Changelog

## v2.2.0
### 🟩 Kick support
- Streamers can now **log in with Kick** as well as Twitch. Commands, timers, moderation, alerts and every Marketplace module work on Kick too.
- On Kick, the shared bot is the Kick app's own bot account. Streamers can still connect their own Kick bot account.
- New **follower alert** for Kick, plus alerts for Kick subs, gifted subs and Kicks.
- Moderation (delete, timeout, ban) uses Kick's official moderation API.
- Kick chat arrives through Kick's signed webhooks. ChatPilot checks every event's signature.

## v2.1.0
### 🛍️ Marketplace
- New **Marketplace** tab: switch on modules and install content packs with one click.
- **Modules:** Loyalty points, Giveaways, Chat polls, Mini-games (gamble, slots, duels), Counters, Auto-replies, Auto shout-out, Welcome back.
- **Content packs:** Starter commands, Fun pack, Gamer info, Engagement timers, Scam & spam shield, Cozy alerts, Hype alerts, Community night bundle.
- Admins can add their own packs by putting `.json` files in the server's `data/marketplace` folder.

### 🔄 Update Center
- New **Updates** tab shows the installed version, the newest release on GitHub and what's new.
- The server checks GitHub every 30 minutes and tells every open dashboard when an update is out.
- Admins install server updates with one click, or turn on automatic updates (Ubuntu installer and Windows start script).
- The Windows and Android apps show a download button when a newer app version exists.

## v2.0.0
- Shared bot account that joins every streamer's channel; streamers can connect their own bot instead.
- ChatPilot server (Docker, Ubuntu installer, Windows scripts); the apps became dashboards.

## v1.0.0
- First release: commands, timers, moderation, alerts, quotes; website, Windows, Android and iOS.
