#!/bin/bash
# Makes a Linux machine a Cookrew sandbox host: E2B Embed (Firecracker microVMs) with the limits a
# Cookrew device needs, the metadata guard, and the SDK settings file Cookrew reads.
#
#   sudo -v && bash sandbox/host/install-embed.sh [--dir /data/e2b] [--commit <e2b-dev/runtime sha>]
#
# Needs: /dev/kvm (bare metal, or a cloud VM with nested virtualization on), Docker with Compose v2,
# passwordless sudo for this user. Idempotent: run again to apply a new pin or limit.
# Writes ~/.e2b-embed/env.sh (0600): E2B_API_KEY / E2B_API_URL / E2B_SANDBOX_URL. Never prints the key.
set -euo pipefail

DIR=/data/e2b
COMMIT=75d4fae5065c4a0ebf3a2c4dfeb28f79d8fd9d99
# 2 MiB pages: 6144 = 12 GiB. A running 2 GB device holds 2 GB of it (measured 2026-12-20: with 4096,
# a fourth device crashed as it started and no template build ran while three were up). Four devices
# and one build VM are 5120.
HUGEPAGES=${HUGEPAGES:-6144}
MAX_SANDBOXES=${MAX_SANDBOXES:-10}
HERE=$(cd "$(dirname "$0")" && pwd)

while [ $# -gt 0 ]; do
  case $1 in
    --dir) DIR=$2; shift 2 ;;
    --commit) COMMIT=$2; shift 2 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
done

say() { printf '== %s\n' "$*"; }
[ -e /dev/kvm ] || { echo "no /dev/kvm: turn on nested virtualization (AWS: modify-instance-cpu-options --nested-virtualization enabled) or use bare metal" >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose v2 is required" >&2; exit 1; }

say "embed files at $DIR (pin $COMMIT)"
sudo -n mkdir -p "$DIR" && sudo -n chown "$(id -u):$(id -g)" "$DIR"
cd "$DIR"
if [ "$(cat PINNED_COMMIT 2>/dev/null)" != "$COMMIT" ]; then
  [ -f .env ] && cp .env ".env.before-$(date +%Y%m%dT%H%M%S)"
  curl -fsSL --max-time 60 --remote-name-all "https://raw.githubusercontent.com/e2b-dev/runtime/$COMMIT/embed/compose/{compose.yaml,.env}"
  echo "$COMMIT" > PINNED_COMMIT
fi

set_env() {
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env
  elif grep -q "^#$1=" .env; then sed -i "s|^#$1=.*|$1=$2|" .env
  else echo "$1=$2" >> .env; fi
}
set_env HUGEPAGES "$HUGEPAGES"
set_env MAX_SANDBOXES_PER_NODE "$MAX_SANDBOXES"

say "stack up"
docker compose up -d --wait >"$DIR/up.log" 2>&1 || { tail -20 "$DIR/up.log" >&2; exit 1; }

say "team limits: a device lives for hours and builds need disk"
# The limits the API enforces live in default_limits (the tiers table is legacy; the seeded team has no tier).
docker compose exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q <<'SQL'
update default_limits set disk_mb = greatest(disk_mb, 12288),
  default_free_disk_size_mb = greatest(default_free_disk_size_mb, 8192),
  max_length_hours = greatest(max_length_hours, 24) where id;
SQL
docker compose restart api >/dev/null

say "metadata guard"
sudo -n install -o root -g root -m 0755 "$HERE/e2b-imds-guard.sh" /usr/local/sbin/e2b-imds-guard
sudo -n tee /etc/systemd/system/e2b-imds-guard.service >/dev/null <<'UNIT'
[Unit]
Description=Block AWS IMDS for E2B Embed sandbox egress
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/e2b-imds-guard
UNIT
sudo -n tee /etc/systemd/system/e2b-imds-guard.timer >/dev/null <<'UNIT'
[Unit]
Description=Re-apply the E2B IMDS guard (the orchestrator container id changes on recreate)
[Timer]
OnBootSec=20s
OnUnitActiveSec=30s
AccuracySec=5s
[Install]
WantedBy=timers.target
UNIT
# The timer is the fallback; this watcher re-guards a recreated orchestrator within a second.
sudo -n tee /etc/systemd/system/e2b-imds-guard-watch.service >/dev/null <<'UNIT'
[Unit]
Description=Re-apply the E2B IMDS guard whenever the orchestrator container starts
After=docker.service
Requires=docker.service
[Service]
ExecStart=/bin/sh -c 'docker events --filter container=e2b-orchestrator-1 --filter event=start --format "{{.Actor.ID}}" | while read -r _; do /usr/local/sbin/e2b-imds-guard; done'
Restart=always
RestartSec=2
[Install]
WantedBy=multi-user.target
UNIT
sudo -n systemctl daemon-reload
sudo -n systemctl enable --now e2b-imds-guard.timer e2b-imds-guard-watch.service >/dev/null
sudo -n systemctl start e2b-imds-guard.service

say "SDK settings for Cookrew (~/.e2b-embed/env.sh)"
umask 077
mkdir -p "$HOME/.e2b-embed"
docker compose logs --no-color ready 2>/dev/null | grep -o 'export E2B_[A-Z_]*=[^ ]*' | sort -u > "$HOME/.e2b-embed/env.sh.new"
grep -q '^export E2B_API_KEY=' "$HOME/.e2b-embed/env.sh.new" || { echo "the stack printed no SDK settings; see docker compose logs ready" >&2; exit 1; }
mv "$HOME/.e2b-embed/env.sh.new" "$HOME/.e2b-embed/env.sh"

say "smoke"
docker compose --profile test run --rm smoke 2>&1 | tail -1
say "done. Next: node sandbox/template/build.mjs --cookrew <the folder Cookrew runs from>"
