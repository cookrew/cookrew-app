#!/usr/bin/env bash
# Install or upgrade the Cookrew Cloud model gateway on the official server.
# Idempotent: run it again with a new bundle to upgrade. Run as root:
#
#   node gateway/build.mjs
#   scp gateway/dist/cookrew-gateway.mjs gateway/deploy/* <server>:/tmp/cookrew-gateway/
#   ssh <server> sudo /tmp/cookrew-gateway/install.sh
#
# It installs Caddy from Caddy's official apt repository if it is absent,
# copies the bundle to /usr/local/lib/cookrew-gateway, writes the env file
# (once; later runs keep your edits) and the systemd unit, adds the
# models.cookrew.dev site to Caddy, and starts both. It never reads or prints
# the access token: it only checks that the token file is there and private.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
RUN_USER=ubuntu
LIB=/usr/local/lib/cookrew-gateway
ETC=/etc/cookrew-gateway
UNIT=/etc/systemd/system/cookrew-gateway.service
CLOUD_DIR=/home/$RUN_USER/.cookrew-cloud
STATE=$CLOUD_DIR/gateway
TOKEN=$CLOUD_DIR/lianlian-access-token
SITES=/etc/caddy/sites
CADDYFILE=/etc/caddy/Caddyfile
IMPORT_LINE="import $SITES/*.caddy"

say() { printf 'cookrew-gateway install: %s\n' "$*"; }
die() { say "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die 'run as root (sudo)'

BUNDLE=${1:-}
if [ -z "$BUNDLE" ]; then
  if [ -f "$HERE/cookrew-gateway.mjs" ]; then BUNDLE=$HERE/cookrew-gateway.mjs; else BUNDLE=$HERE/../dist/cookrew-gateway.mjs; fi
fi
[ -f "$BUNDLE" ] || die "no bundle at $BUNDLE (build it with: node gateway/build.mjs)"
for part in cookrew-gateway.service cookrew-gateway.env models.cookrew.dev.caddy; do
  [ -f "$HERE/$part" ] || die "missing $HERE/$part"
done

NODE=${NODE:-$(command -v node || true)}
[ -n "$NODE" ] && [ -x "$NODE" ] || die 'node not found; set NODE=/path/to/node'
"$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || die "node 22 or later is needed ($NODE is $("$NODE" --version))"
id "$RUN_USER" >/dev/null 2>&1 || die "no user $RUN_USER"

[ -f "$TOKEN" ] || die "the access token file $TOKEN is missing"
runuser -u "$RUN_USER" -- test -r "$TOKEN" || die "$RUN_USER cannot read $TOKEN"
chmod 600 "$TOKEN"

# 1. Caddy, from its official apt repository (https://caddyserver.com/docs/install#debian-ubuntu-raspbian).
if ! command -v caddy >/dev/null 2>&1; then
  say 'installing Caddy'
  apt-get update
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update
  apt-get install -y caddy
fi

# 2. The bundle.
install -d -m 0755 "$LIB"
install -m 0755 "$BUNDLE" "$LIB/cookrew-gateway.mjs.new"
mv -f "$LIB/cookrew-gateway.mjs.new" "$LIB/cookrew-gateway.mjs"

# 3. Its state folder (the sub-key store, 0600 inside).
[ -d "$CLOUD_DIR" ] || install -d -m 0700 -o "$RUN_USER" -g "$RUN_USER" "$CLOUD_DIR"
install -d -m 0700 -o "$RUN_USER" -g "$RUN_USER" "$STATE"

# 4. The env file, once.
install -d -m 0755 "$ETC"
[ -f "$ETC/gateway.env" ] || install -m 0644 "$HERE/cookrew-gateway.env" "$ETC/gateway.env"

# 5. The settings must check out before anything restarts.
runuser -u "$RUN_USER" -- env -i PATH=/usr/bin:/bin bash -c "set -a; . '$ETC/gateway.env'; set +a; exec '$NODE' '$LIB/cookrew-gateway.mjs' check-config" ||
  die "check-config failed; fix $ETC/gateway.env"

# 6. The unit, with this node, and the service (re)started on the new bundle.
sed "s#@NODE@#$NODE#g" "$HERE/cookrew-gateway.service" > "$UNIT.new"
chmod 0644 "$UNIT.new"
mv -f "$UNIT.new" "$UNIT"
systemctl daemon-reload
systemctl enable cookrew-gateway >/dev/null
systemctl restart cookrew-gateway

# 7. Caddy: the site in its own file, imported by the main Caddyfile. The stock
#    Caddyfile (the :80 welcome page) is set aside and replaced; any other is kept
#    and only gains the import line.
install -d -m 0755 "$SITES"
install -m 0644 "$HERE/models.cookrew.dev.caddy" "$SITES/cookrew-gateway.caddy"
if [ ! -f "$CADDYFILE" ] || grep -q 'root \* /usr/share/caddy' "$CADDYFILE"; then
  [ ! -f "$CADDYFILE" ] || [ -f "$CADDYFILE.orig" ] || cp "$CADDYFILE" "$CADDYFILE.orig"
  printf '{\n\t# Port 80 is closed on this host: no HTTP listener for redirects.\n\tauto_https disable_redirects\n}\n\n%s\n' "$IMPORT_LINE" > "$CADDYFILE"
elif ! grep -qxF "$IMPORT_LINE" "$CADDYFILE"; then
  printf '\n%s\n' "$IMPORT_LINE" >> "$CADDYFILE"
fi
caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null || die "Caddy refused $CADDYFILE"
systemctl enable caddy >/dev/null
if systemctl is-active --quiet caddy; then systemctl reload caddy; else systemctl restart caddy; fi

# 8. Up?
PORT=$(sed -n 's/^COOKREW_GATEWAY_PORT=//p' "$ETC/gateway.env" | tail -n 1)
PORT=${PORT:-8790}
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then
    say "gateway up on 127.0.0.1:$PORT; Caddy serves https://models.cookrew.dev (the first certificate can take a minute)"
    say 'logs: journalctl -u cookrew-gateway -f'
    exit 0
  fi
  sleep 1
done
die 'the gateway did not answer /healthz in 30 s: journalctl -u cookrew-gateway -n 50'
