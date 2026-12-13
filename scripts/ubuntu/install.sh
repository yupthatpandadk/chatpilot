#!/usr/bin/env bash
# ChatPilot server installer for Ubuntu 22.04+.
#   curl -fsSL https://raw.githubusercontent.com/yupthatpandadk/chatpilot/main/scripts/ubuntu/install.sh | sudo bash
# Safe to run again: it updates ChatPilot and keeps your settings and data.
set -euo pipefail
DIR=/opt/chatpilot
REPO=https://github.com/yupthatpandadk/chatpilot.git
PORT=3000

if [ "$(id -u)" -ne 0 ]; then echo "Please run with sudo."; exit 1; fi
ask() { local prompt="$1" def="${2:-}" ans; read -r -p "$prompt${def:+ [$def]}: " ans </dev/tty; echo "${ans:-$def}"; }

echo "== 1/4 Installing Docker, Git and Tailscale =="
apt-get update -qq
apt-get install -y -qq docker.io docker-compose-v2 git curl python3 >/dev/null
systemctl enable --now docker >/dev/null
if ! command -v tailscale >/dev/null; then curl -fsSL https://tailscale.com/install.sh | sh; fi

echo "== 2/4 Getting ChatPilot =="
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else git clone --depth 1 "$REPO" "$DIR"; fi
cd "$DIR"

echo "== 3/4 Public HTTPS address (Tailscale Funnel) =="
if ! tailscale status >/dev/null 2>&1; then
  echo "Log in to Tailscale (opens a link):"
  tailscale up
fi
if ! tailscale funnel --bg "$PORT"; then
  echo
  echo "Funnel isn't allowed on your Tailscale account yet. Open the link shown above, allow it, then run this installer again."
  exit 1
fi
HOST=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
URL="https://$HOST"
echo "Your server address: $URL"

echo "== 4/4 Settings =="
if [ ! -f .env ]; then
  echo "Create a Twitch app at https://dev.twitch.tv/console/apps"
  echo "  OAuth Redirect URL: $URL/auth/callback    Category: Chat Bot    Client type: Confidential"
  CID=$(ask "Twitch Client ID")
  SEC=$(ask "Twitch Client Secret")
  ADM=$(ask "Your Twitch username (admin)")
  cat > .env <<ENV
TWITCH_CLIENT_ID=$CID
TWITCH_CLIENT_SECRET=$SEC
PUBLIC_URL=$URL
ADMIN_LOGINS=$ADM
PORT=$PORT
CHATPILOT_UPDATER=systemd
ENV
  chmod 600 .env
else
  sed -i "s#^PUBLIC_URL=.*#PUBLIC_URL=$URL#" .env
  grep -q '^CHATPILOT_UPDATER=' .env || echo 'CHATPILOT_UPDATER=systemd' >> .env
  echo "Kept your existing settings in $DIR/.env"
fi
# Optional: Kick
if ! grep -q '^KICK_CLIENT_ID=.\+' .env; then
  echo
  echo "Kick (optional): create an app at https://kick.com/settings/developer, logged in as the Kick account that should be the shared bot."
  echo "  Redirect URL: $URL/auth/kick/callback    Webhook URL: $URL/kick/webhook (turn webhooks on)"
  KID=$(ask "Kick Client ID (leave empty to skip Kick)")
  if [ -n "$KID" ]; then
    KSEC=$(ask "Kick Client Secret")
    sed -i '/^KICK_CLIENT_ID=/d;/^KICK_CLIENT_SECRET=/d' .env
    printf 'KICK_CLIENT_ID=%s\nKICK_CLIENT_SECRET=%s\n' "$KID" "$KSEC" >> .env
  fi
fi
mkdir -p data

# Update Center: the server drops data/update-request; systemd notices and runs the updater.
cat > /etc/systemd/system/chatpilot-update.service <<UNIT
[Unit]
Description=ChatPilot updater
[Service]
Type=oneshot
ExecStart=$DIR/scripts/ubuntu/update.sh
UNIT
cat > /etc/systemd/system/chatpilot-update.path <<UNIT
[Unit]
Description=Watch for ChatPilot update requests
[Path]
PathExists=$DIR/data/update-request
[Install]
WantedBy=multi-user.target
UNIT
chmod +x scripts/ubuntu/*.sh
systemctl daemon-reload
systemctl enable --now chatpilot-update.path >/dev/null

docker compose up -d --build
echo
echo "ChatPilot is running at $URL"
echo "1. Make sure your Twitch app's OAuth Redirect URL is exactly: $URL/auth/callback"
echo "2. Open $URL, log in, then Settings -> Admin: shared bot -> Connect shared bot."
echo "Logs: sudo docker compose -f $DIR/docker-compose.yml logs -f"
echo "Updates: install them from the Update Center in the dashboard (or run this installer again)."
