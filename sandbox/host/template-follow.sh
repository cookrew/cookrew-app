#!/bin/bash
# THE TEMPLATE FOLLOWS THE RELEASES. Runs on a sandbox host as root, from a timer
# (template-follow.timer, install-follow.sh). A release reached no sandbox until someone rebuilt the template by
# hand: on 2026-12-20 sandboxes ran four versions behind and without their fixes.
#
# Each run: the latest published release; nothing to do when the template is already it.
# Otherwise its Linux archive (checked against the digest GitHub gives), the template's own
# build files at that tag, a TEST template, template-probe.mjs in a sandbox started from
# it, and only then the live template, probed again. A version that fails is written to
# follow.failed and left alone until a newer release, or until that file is removed.
#
# The host pulls: nothing outside is given a way in. No token is needed, the repository is public.
set -Eeuo pipefail

REPO=${COOKREW_REPO:-cookrew/cookrew-app}
RUN_AS=${COOKREW_HOST_USER:-ubuntu}
SHIP=${COOKREW_SHIP:-/home/$RUN_AS/ship}
# The folder template builds run in: its node_modules holds the e2b SDK.
TPL=${COOKREW_TEMPLATE_DIR:-$SHIP/tpl-0849}
MIN_FREE_GB=${COOKREW_MIN_FREE_GB:-15}
# A build VM is 2 GB: 1024 pages of 2 MiB, and some to spare.
BUILD_PAGES=${COOKREW_BUILD_PAGES:-1152}
TRIES=3
LOG=$SHIP/follow.log
HERE=$(cd "$(dirname "$0")" && pwd)

exec 8>"$SHIP/.follow.lock"
flock -n 8 || exit 0

say() { echo "$(date -u +%FT%TZ) $*" >>"$LOG"; }
as_user() { sudo -u "$RUN_AS" -H env PATH="/home/$RUN_AS/.local/node/bin:/usr/local/bin:/usr/bin:/bin" "$@"; }
# Old builds go, never one a running sandbox booted from (template-prune.py): the sandboxes are
# listed first, and a list that cannot be had means nothing is removed. Every prune stays in the log.
prune() {
  local list=$SHIP/running.json
  rm -f "$list"
  as_user cp "$HERE/template-running.mjs" "$TPL/template-running.mjs"
  # The list and the log are this script's files (root's): the redirections stay outside the user's shell.
  if ! as_user bash -c "cd '$TPL' && set -a && . /home/$RUN_AS/.e2b-embed/env.sh && set +a && node template-running.mjs" >"$list" 2>>"$SHIP/prune-follow.log"; then
    rm -f "$list"
    say "prune skipped: the running sandboxes could not be listed"
    return 0
  fi
  { echo "== $(date -u +%FT%TZ) $*"; python3 -I "$HERE/template-prune.py" --running "$list" --apply 2>&1 || true; } >>"$SHIP/prune-follow.log"
}

latest=$(curl -fsS --max-time 20 -H 'accept: application/vnd.github+json' "https://api.github.com/repos/$REPO/releases/latest") || exit 0
read -r V URL DIGEST < <(python3 -I -c '
import json, sys
r = json.load(sys.stdin)
v = r.get("tag_name", "").lstrip("v")
a = next((a for a in r.get("assets", []) if a["name"] == "Cookrew-%s-linux-x64.tar.gz" % v), None)
print(v, a["browser_download_url"] if a else "-", (a.get("digest") or "-") if a else "-")
' <<<"$latest") || exit 0
[[ $V =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 0
have=$(cat "$SHIP/template.version" 2>/dev/null || true)
[ "$V" = "$have" ] && exit 0
# Never backwards: a template newer than the latest release stays.
[ "$(printf '%s\n%s\n' "$V" "$have" | sort -V | tail -1)" = "$V" ] || exit 0
# A version that failed is tried again on the next runs, three times in all: a build can die of
# something that passes (2026-12-20: no memory for the build VM while three sandboxes ran), and a
# mark that never lifts leaves the template behind until the next release.
tries=0
if read -r failed_v failed_n <"$SHIP/follow.failed" 2>/dev/null && [ "$failed_v" = "$V" ]; then tries=${failed_n:-1}; fi
[[ $tries =~ ^[0-9]+$ ]] || tries=$TRIES
[ "$tries" -lt "$TRIES" ] || exit 0
[ "$URL" != "-" ] || { say "$V has no Linux archive yet"; exit 0; }
[[ $DIGEST =~ ^sha256:[0-9a-f]{64}$ ]] || { say "$V: the archive has no sha256 digest; not taken"; exit 0; }

fail() { say "FAILED $V (try $((tries + 1)) of $TRIES): $*"; echo "$V $((tries + 1))" >"$SHIP/follow.failed"; exit 1; }
# A build starts a VM of its own, in huge pages. With too few free it dies of "cannot allocate
# memory", and a sandbox started beside it can too: wait for a later run, and mark nothing.
pages=$(awk '/^HugePages_Free:/ {f = $2} /^HugePages_Rsvd:/ {r = $2} END {print f - r}' /proc/meminfo)
if [ "$pages" -lt "$BUILD_PAGES" ]; then say "$V waits: $pages huge pages free, a build needs $BUILD_PAGES"; exit 0; fi
trap 'fail "line $LINENO"' ERR

say "template $have -> $V"
prune "before $V"
free=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
[ "$free" -ge "$MIN_FREE_GB" ] || fail "only ${free}G free, ${MIN_FREE_GB}G needed"

TAR=$SHIP/Cookrew-$V-linux-x64.tar.gz
if [ ! -f "$TAR" ]; then
  as_user curl -fsSL --max-time 600 -o "$TAR.part" "$URL"
  [ "sha256:$(sha256sum "$TAR.part" | cut -d' ' -f1)" = "$DIGEST" ] || fail "the archive does not match its digest"
  as_user mv "$TAR.part" "$TAR"
fi
WANT=$(tar -xzOf "$TAR" "Cookrew-$V-linux-x64/cookrew" | sha256sum | cut -d' ' -f1)

# The template's build files as that release has them.
SRC=$(as_user mktemp -d)
as_user bash -c "curl -fsSL --max-time 300 'https://codeload.github.com/$REPO/tar.gz/refs/tags/v$V' | tar -xz -C '$SRC' --strip-components=1 --wildcards '*/sandbox/template' '*/scripts/check-mygo-linux.mjs' '*/scripts/node-runtime.cjs'"
as_user mkdir -p "$TPL/sandbox" "$TPL/scripts"
# By content, so a file that did not change keeps its time: the build packs this folder, and
# an archive with new times is a new layer, which rebuilds every layer after it (Chrome too).
as_user rsync -rc "$SRC/sandbox/template/" "$TPL/sandbox/template/"
# The probe is this host's installed one, not the release's: a release cannot loosen what it is held to.
as_user cp "$HERE/template-probe.mjs" "$TPL/template-probe.mjs"
as_user cp "$SRC/scripts/check-mygo-linux.mjs" "$SRC/scripts/node-runtime.cjs" "$TPL/scripts/"
rm -rf "$SRC"

build() { as_user bash -c "cd '$TPL' && node sandbox/template/build.mjs --cookrew '$TAR' $1 >'$SHIP/build-$V-$2.log' 2>&1" || fail "the $2 template did not build: $(tail -3 "$SHIP/build-$V-$2.log" | tr '\n' ' ')"; }
probe() { as_user bash -c "cd '$TPL' && set -a && . /home/$RUN_AS/.e2b-embed/env.sh && set +a && node template-probe.mjs '$1' '$WANT' >'$SHIP/probe-$V-$2.log' 2>&1" || fail "the $2 template did not pass: $(grep -E '^FAIL|failed' "$SHIP/probe-$V-$2.log" | tr '\n' ' ')"; }

build '--alias cookrew-device-test' test
probe cookrew-device-test test
build '' live
probe cookrew-device live

as_user bash -c "echo '$V' >'$SHIP/template.version'"
rm -f "$SHIP/follow.failed"
# Keep this archive and the one before it.
ls -t "$SHIP"/Cookrew-*-linux-x64.tar.gz 2>/dev/null | tail -n +3 | xargs -r rm -f
prune "after $V"
trap - ERR
say "template $V is live ($(df --output=avail -BG / | tail -1 | tr -dc 0-9)G free)"
