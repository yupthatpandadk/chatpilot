#!/usr/bin/env bash
# ChatPilot updater (Ubuntu). Run by systemd when the server asks for an update from the Update Center,
# or by hand:  sudo /opt/chatpilot/scripts/ubuntu/update.sh [vX.Y.Z]
set -uo pipefail
# Run from a copy: the update replaces this very file.
if [ "${CP_UPD_COPY:-}" != 1 ]; then cp "$0" /tmp/chatpilot-update.sh; CP_UPD_COPY=1 exec bash /tmp/chatpilot-update.sh "$@"; fi
DIR=/opt/chatpilot
REQ="$DIR/data/update-request"
STATUS="$DIR/data/update-status.json"
cd "$DIR" || exit 1

TAG="${1:-}"
if [ -z "$TAG" ] && [ -f "$REQ" ]; then TAG=$(tr -d '[:space:]' < "$REQ"); fi
rm -f "$REQ"
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || TAG=""

status() { printf '{"ok":%s,"tag":"%s","message":"%s","at":"%s"}\n' "$1" "$TAG" "$2" "$(date -Is)" > "$STATUS"; echo "$2"; }

echo "Updating ChatPilot to ${TAG:-latest main}..."
if [ -n "$TAG" ]; then
  git fetch --depth 1 origin "refs/tags/$TAG:refs/tags/$TAG" && git reset --hard "$TAG" || { status false "Could not download $TAG"; exit 1; }
else
  git fetch --depth 1 origin main && git reset --hard origin/main || { status false "Could not download the update"; exit 1; }
fi
if docker compose up -d --build; then
  status true "Updated to ${TAG:-latest}"
  docker image prune -f >/dev/null 2>&1 || true
else
  status false "Docker build failed, see: sudo journalctl -u chatpilot-update"
  exit 1
fi
