#!/bin/bash
# Installs template-follow.sh on a sandbox host and starts its timer. Run as root, from this folder:
#   sudo ./install-follow.sh            every 5 minutes
#   sudo ./install-follow.sh --remove   stop and remove it
# The script and its probe are copied to /opt/cookrew-follow: a release does not replace them.
set -euo pipefail
DIR=/opt/cookrew-follow
UNIT=/etc/systemd/system/cookrew-template-follow
if [ "${1:-}" = "--remove" ]; then
  systemctl disable --now cookrew-template-follow.timer 2>/dev/null || true
  rm -f "$UNIT.service" "$UNIT.timer"
  systemctl daemon-reload
  echo removed
  exit 0
fi
here=$(cd "$(dirname "$0")" && pwd)
install -d -m 755 "$DIR"
install -m 755 "$here/template-follow.sh" "$DIR/template-follow.sh"
install -m 644 "$here/template-probe.mjs" "$DIR/template-probe.mjs"
install -m 644 "$here/template-running.mjs" "$DIR/template-running.mjs"
install -m 755 "$here/template-prune.py" "$DIR/template-prune.py"
cat >"$UNIT.service" <<UNIT
[Unit]
Description=Cookrew sandbox template follows the latest release
After=network-online.target

[Service]
Type=oneshot
ExecStart=$DIR/template-follow.sh
TimeoutStartSec=3600
UNIT
cat >"$UNIT.timer" <<UNIT
[Unit]
Description=Cookrew sandbox template follows the latest release

[Timer]
OnBootSec=3min
OnUnitActiveSec=5min
RandomizedDelaySec=30

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now cookrew-template-follow.timer
systemctl list-timers cookrew-template-follow.timer --no-pager | sed -n 1,3p
