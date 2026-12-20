#!/bin/bash
# Runs INSIDE a cookrew-device sandbox, started by the host (src/main/sandbox-host) after it
# wrote /home/user/.cookrew-boot/{boot.json,join-code}. Starts the display, Magpie and Cookrew.
# Cookrew finishes the boot itself (src/main/sandbox-boot.ts): join, Magpie, workspace, agent.
# Idempotent: a second start leaves running pieces alone.
set -u
BOOT=/home/user/.cookrew-boot
LOGS=/home/user/.cookrew-boot/logs
mkdir -p "$LOGS"
chmod 700 "$BOOT"
# One start at a time: two racing starts must not launch two Cookrews. Everything started
# below closes the lock (9>&-): Xvfb and Magpie outlive this script, and while they held it
# no later start could ever run ("another start holds the lock", found in a sandbox 2026-12-20).
exec 9>"$BOOT/.start.lock"
flock -w 30 9 || { echo "another start holds the lock" >&2; exit 1; }

export DISPLAY=:99
export PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin
export HOME=/home/user

running() { pgrep -u "$(id -u)" -f "$1" >/dev/null 2>&1; }

if ! running 'Xvfb :99'; then
  setsid Xvfb :99 -screen 0 1600x1000x24 -nolisten tcp >"$LOGS/xvfb.log" 2>&1 < /dev/null 9>&- &
  for _ in $(seq 1 50); do [ -S /tmp/.X11-unix/X99 ] && break; sleep 0.1; done
fi

if ! running 'magpie serve'; then
  setsid magpie serve --web=127.0.0.1:3430 >"$LOGS/magpie.log" 2>&1 < /dev/null 9>&- &
fi

if ! running '/opt/cookrew/'; then
  if [ -x /opt/cookrew/cookrew ] && [ -x /opt/cookrew/cookrewd ]; then
    # The MyGo app (scripts/mygo-graft-linux.cjs), its daemon on the node beside it. Go's
    # flags, not Chromium's: --disable-gpu would stop it at the door, and with no GPU
    # device it draws in memory by itself.
    APP=(/opt/cookrew/cookrew)
  elif [ -x /opt/cookrew/cookrew ]; then
    # An Electron linux-unpacked build.
    APP=(/opt/cookrew/cookrew --disable-gpu)
  else
    APP=(/opt/cookrew/node_modules/electron/dist/electron /opt/cookrew --disable-gpu)
  fi
  cd /home/user || exit 1
  COOKREW_SANDBOX_BOOT="$BOOT" setsid "${APP[@]}" >"$LOGS/cookrew.log" 2>&1 < /dev/null 9>&- &
fi
echo started
