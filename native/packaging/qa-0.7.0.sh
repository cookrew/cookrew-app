#!/bin/zsh
# QA of the packaged MyGo app (0.7.0) against a local registry and test accounts.
#
#   native/packaging/qa-0.7.0.sh <Cookrew MyGo.app | Cookrew-MyGo-*.zip>
#
# Never touches the owner's account, ~/.cookrew, /Applications/Cookrew.app, or
# the Cookrew in use: every daemon it starts is isolated (its own HOME, TMPDIR,
# userData and ports) and every account is made on a loopback registry in a temp
# folder. What it does:
#   1. unpacks the side bundle to a temp folder (a zip) or uses the .app given;
#   2. window: starts it under -sandbox and reads the release smoke's own view
#      (GET /debug/state: version, ui, screen) and a window capture;
#   3. backend: native/core/daemon · TestPackagedAccountQA — the bundle's own
#      asar daemon over its owner link: fresh boot, claim (registration), a
#      workspace, a desktop pair code and a second device joining with it,
#      sign-out, ladder sign-in, restart, persistence.
# Exits non-zero and says which step failed.
export PATH=/opt/homebrew/bin:$PATH
set -u
REPO=$(cd "$(dirname "$0")/../.." && pwd)
IN=${1:-}
[ -n "$IN" ] || { echo "usage: $0 <Cookrew MyGo.app | Cookrew-MyGo-*.zip>" >&2; exit 2 }
TMP=$(mktemp -d /tmp/crn-qa070.XXXXXX)
trap 'rm -rf "$TMP"' EXIT
APP=""
case "$IN" in
  *.zip) ditto -xk "$IN" "$TMP/unpacked" || exit 1; APP="$TMP/unpacked/Cookrew MyGo.app" ;;
  *.app) APP=$(cd "$IN" && pwd) ;;
  *) echo "expected an .app or a .zip" >&2; exit 2 ;;
esac
[ -x "$APP/Contents/MacOS/Cookrew MyGo" ] || { echo "not the packaged MyGo app: $APP" >&2; exit 1 }
ID=$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$APP/Contents/Info.plist")
[ "$ID" = "dev.cookrew.app.side" ] || { echo "not the side copy (identifier $ID): its own userData is what keeps the owner's alone" >&2; exit 1 }
echo "app      $APP"
echo "version  $(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$APP/Contents/Info.plist")"

fail=0
# The app in use's own state: a fingerprint taken before and after, so "the
# Electron data is unchanged" is measured, not assumed.
owner_state() {
  local out=""
  for f in "$HOME/.cookrew/account.json" "$HOME/.cookrew/agents.json" \
           "$HOME/Library/Application Support/cookrew/window-state.json" \
           "$HOME/Library/Application Support/cookrew/shell-prefs.json"; do
    [ -f "$f" ] && out="$out$(shasum -a 256 "$f" | cut -c1-12) $(stat -f '%m' "$f") $f"$'\n'
  done
  printf '%s' "$out"
}
BEFORE=$(owner_state)
echo
echo "── 0. the app in use's state, before"
[ -n "$BEFORE" ] && printf '%s\n' "$BEFORE" | sed 's/^/  /' || echo "  (none on this Mac)"

echo
echo "── 1. the window, first start (sandbox: no account, no owner data)"
S="$TMP/sandbox"
PORT=18731
# MYGO_SINGLE_INSTANCE=1: the lock is the bundle's identifier, so this copy would
# be refused while the owner runs Cookrew MyGo.app of the same id (measured 0.7.0:
# the window never came up and the log stayed empty). The env is mygo's own test seam.
(MYGO_SINGLE_INSTANCE=1 "$APP/Contents/MacOS/Cookrew MyGo" -sandbox "$S" -port $PORT --remote-debugging-port=$((PORT+2480)) > "$TMP/window.log" 2>&1 &)
STATE=""
for i in $(seq 1 40); do
  STATE=$(curl -s -m2 "http://127.0.0.1:$((PORT+2480))/debug/state")
  case "$STATE" in *'"screen":"first-run"'*|*'"screen":"app"'*) break ;; esac
  sleep 1
done
echo "  /debug/state ${STATE:-nothing after 40s}"
case "$STATE" in
  *'"ui":"ok"'*'"screen":"first-run"'*) echo "  ✓ first start reached the check screen" ;;
  *'"ui":"ok"'*) echo "  ! ui ok but screen is not first-run: ${STATE}" ;;
  *) echo "  ✗ the window did not come up"; fail=1 ;;
esac
PID=$(pgrep -f "qa-side|$S" | head -1)
[ -n "$PID" ] && kill -USR1 "$PID" 2>/dev/null && sleep 2 && [ -f "$S/shots/01.png" ] && echo "  ✓ window captured ($S/shots/01.png)"
[ -n "$PID" ] && kill "$PID" 2>/dev/null
sleep 1

echo
echo "── 2. the bundle's daemon: registration, pair code, sign-out, restart"
OUT="$TMP/daemon-qa.log"
# In native/: the module is there, and only go test's own status counts (never a pipe's last command).
(cd "$REPO/native" && COOKREW_QA_SIDE_APP="$APP" go test ./core/daemon -run '^TestPackagedAccountQA$' -count=1 -v) > "$OUT" 2>&1
RC=$?
sed 's/^/  /' "$OUT"
if [ $RC = 0 ]; then
  echo "  ✓ the account and workspace flows passed"
else
  echo "  ✗ the daemon QA failed (exit $RC; $OUT)"; fail=1
fi

echo
echo "── 3. the app in use's state, after (must be identical)"
AFTER=$(owner_state)
if [ "$BEFORE" = "$AFTER" ]; then
  echo "  ✓ unchanged (contents and mtimes)"
else
  echo "  ✗ it changed:"; diff <(printf '%s\n' "$BEFORE") <(printf '%s\n' "$AFTER") | sed 's/^/    /'; fail=1
fi

echo
if [ $fail = 0 ]; then echo "QA PASSED"; else echo "QA FAILED"; fi
exit $fail
