#!/bin/bash
# A Linux desktop of the fixture: an X screen with one red window on it, and the
# official native app (/release/cookrew) signed in with the account in /qa.
set -eu
export HOME=/qa/home XDG_CONFIG_HOME=/qa/home/.config XDG_RUNTIME_DIR=/qa/run TMPDIR=/qa/tmp
export COOKREW_HOME=/qa/home/.cookrew COOKREW_MULTIPLEXER=direct COOKREW_TELEMETRY=0 COOKREW_INTERACTIVE_BROWSER=0
export COOKREW_REGISTRY="$REGISTRY" COOKREW_SITE="$REGISTRY" DISPLAY=:88
mkdir -p "$COOKREW_HOME" /qa/run /qa/tmp /qa/workspace
chmod 700 /qa/run "$COOKREW_HOME"
cp /qa/account.json "$COOKREW_HOME/account.json"
Xvfb :88 -screen 0 1280x800x24 >/qa/xvfb.log 2>&1 &
for _ in $(seq 1 50); do xdpyinfo >/dev/null 2>&1 && break; sleep .2; done
# What the viewer must see: a red square at the right of the screen.
xlogo -bg red -fg red -geometry 600x600+650+10 >/qa/xlogo.log 2>&1 &
exec dbus-run-session -- /release/cookrew >/qa/linux.log 2>&1
