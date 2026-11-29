# cookrew-relay

The Cookrew canvas relay as a program of its own. A desktop dials out and holds its own line (`/v2/canvas/link/<device>`), and renews the line's pass without dropping it (`/v2/canvas/link/<device>/pass`, see [Renewing a line's pass](#renewing-a-lines-pass)). A phone or the console reaches that desktop's API through the line (`/api/m/<machine>/…`). The relay code is `src/canvas.ts`, the same code the registry mounts. Here it sits behind **relay passes**: tokens the registry signs and the relay checks offline. The relay has no account store and makes no call to the registry per request.

With `turn.enabled`, the same program runs and supervises **coturn** as its TURN server, and hands callers short-lived TURN credentials at `GET /v1/turn` (see [TURN](#turn)).

One file, node 22 or later, no packages. TURN also needs coturn 4.6.0 or later on the box.

## Build

```sh
node relay/build.mjs          # → relay/dist/cookrew-relay.mjs  (+ dist/LICENSES.txt)
relay/dist/cookrew-relay.mjs --version
```

## Config

The config path is `--config <file>`, then `$COOKREW_RELAY_CONFIG`, then `/etc/cookrew-relay/relay.json`. Any setting can be overridden as `COOKREW_RELAY_<SECTION>_<KEY>`, with camelCase written as SNAKE (`registry.keysUrl` → `COOKREW_RELAY_REGISTRY_KEYS_URL`). A file key or `COOKREW_RELAY_*` variable that is not a setting is an error, and the error names the closest real setting.

```json
{
  "node": { "name": "Relay Frankfurt 1", "id": "fra-1" },
  "publicOrigin": "https://fra-1.relay.cookrew.dev",
  "listen": { "https": ":443", "http": ":80", "health": "127.0.0.1:9790" },
  "tls": {
    "cert": "/etc/cookrew-relay/tls/fullchain.pem",
    "key": "/etc/cookrew-relay/tls/privkey.pem"
  },
  "registry": {
    "keysUrl": "https://api.cookrew.dev/v2/relay/keys",
    "pinnedKeys": [{ "kty": "OKP", "crv": "Ed25519", "x": "…", "kid": "reg-2026-11" }],
    "pollSeconds": 60
  },
  "consoleOrigin": "https://console.cookrew.dev",
  "stateDir": "/var/lib/cookrew-relay",
  "limits": { "linksPerAccount": 8, "exchangesPerLink": 64, "shutdownGraceMs": 5000 },
  "turn": { "enabled": true, "listenIp": "172.16.0.10", "publicIp": "47.82.111.228", "vpcCidr": "172.16.0.0/16" }
}
```

| Setting | Default | Notes |
|---|---|---|
| `node.id` | required | Lowercase letters, digits and dashes. Passes must carry `aud = "relay:<id>"`. |
| `publicOrigin` | required | An https origin with no path. Plain http redirects here. |
| `listen.https` / `listen.http` / `listen.health` | `:443` / `:80` / `127.0.0.1:9790` | `http: null` turns the redirect off. `health` must be a loopback address. |
| `tls.cert`, `tls.key` | required | Absolute paths. The pair is checked at start and on every reload. |
| `registry.pinnedKeys` | `[]` | Ed25519 public JWKs. A key with no `kid` is addressed by its RFC 7638 thumbprint. |
| `registry.keysUrl` | `null` | The registry's relay feed, `GET /v2/relay/keys`: keys, revoked ids and retired-account digests. Required unless `allowNoRevocations`. |
| `registry.pollSeconds` | `60` | How often `keysUrl` is read (10–3600). |
| `registry.maxStaleSeconds` | `600` | A revocation list older than this is not believed, and **every pass is refused** (and every held line ends) until a newer one arrives (60–86400, at least twice `pollSeconds`). |
| `registry.legacyKeysDocument` | `false` | Read the older `/v2/keys` document instead of the feed. Off, only a whole, dated feed (`complete: true`, `at`, `windowMs`) is taken, and a `keysUrl` ending in `/v2/keys` is a config error. |
| `registry.allowNoRevocations` | `false` | **Test boxes only.** Run with no `keysUrl`, so with no revocation list at all. |
| `consoleOrigin` | `null` | The one page origin answered on `/api/m/…` and `/v1/turn`. Null answers no page. |
| `plaintextRoutes` | `false` | Carry a machine's plain API as well as its sealed session (`~seal/…`). Off, a plain request is refused `403 sealed-only`. |
| `stateDir` | `/var/lib/cookrew-relay` | Where line sightings (`line-seen.json`) and the TURN secret live. |
| `limits.*` | the registry's own bounds | `exchangesPerLink`, `linksPerAccount`, `headDeadlineMs`, `idleDeadlineMs`, `bodyBudget`, `lineQueueMax`, `shutdownGraceMs`. See `src/canvas-policy.ts` and `src/config-fields.ts`. |
| `turn.*` | off | See [TURN](#turn). |

You must set `registry.keysUrl` (or `registry.allowNoRevocations: true` on a test box), and `registry.pinnedKeys`, `registry.keysUrl`, or both, so that some key can verify a pass.

`cookrew-relay check-config` checks the file and the files it points to, and, with `turn.enabled`, that coturn is there and is 4.6.0 or later. Exit code 0 means valid, 78 means the config is invalid, and 70 means coturn is missing or too old. `--no-turn` skips the coturn check, as it does for `up`.

## Passes

A pass uses the registry's token format: `base64url(claims).base64url(Ed25519 signature)`. Times are in **milliseconds**.

```
{ sub, dev, dn, scope: "relay", aud: "relay:<node id>", role: "line" | "caller",
  mach: [<device ids>], sid, iat, exp, jti, kid }
```

* **Line.** The desktop sends `Authorization: Bearer <line pass>` on both halves of its line. `dev` must be listed in `mach`.
* **Caller.** The caller sends `x-cookrew-session: <caller pass>`. Its `Authorization` header goes to the machine unread.
* **Validity.** The relay allows 60 s of clock skew at both ends. It refuses a pass whose `dev`, `sid` or `jti` is on the polled revoked list, every pass while that list is older than `registry.maxStaleSeconds`, and a deleted account's passes.
* **Unknown key.** If a pass names a `kid` the relay doesn't know, the relay refetches `keysUrl` once, at most once every 60 s.
* **Asked again.** Every 15 s the relay puts each held line and each exchange in flight to the same checks. A line whose pass no longer stands ends, both halves, so the desktop redials. An exchange is cut.

### Renewing a line's pass

A line pass lasts 10 minutes and a line lasts for hours. Instead of redialling when the pass runs out, the desktop renews it in place. The line, both halves, and every exchange on it stay open.

```
POST /v2/canvas/link/<device id>/pass
Authorization: Bearer <the line pass the line stands on now>
Content-Type: application/json

{ "pass": "<a new line pass>" }
```

The new pass takes the seat only if all of these hold:

* The Bearer is a valid line pass for this very line, the same name the downlink holds.
* The Bearer is the pass the line stands on now. The seat must still stand: a renewal doesn't revive a line whose pass has already run out.
* The new pass is a valid line pass on its own: signed, this relay's `aud`, in date, not revoked, account not deleted, and `dev` listed in `mach`.
* The new pass has the same `sub`, `dev` and `sid` (the same sign-in) as the seat.
* The new pass's `exp` is **later** than the seat's.

From then on, the sweep asks about the new pass. Revoking its `jti`, its `sid` or its device ends the line. Revoking the old pass's `jti` no longer does. A renewal never takes a name: a second claim on a held name is still refused (`name-taken`), and another account's pass names another line.

| Answer | When | Line |
|---|---|---|
| `200 { ok: true, exp }` | Renewed. Also returned when the new pass is already the seat, so a desktop that lost the answer can repeat the same request. | Held, now on the new pass |
| `400 bad_renewal` | The body isn't `{ "pass": "…" }` | Unchanged |
| `401 unauthenticated` | No Bearer, or one that isn't a valid line pass (run out, revoked, another relay's) | Unchanged; it ends on the next sweep if its own pass is gone |
| `403 not_this_device` | The Bearer is another device's | Unchanged |
| `403 renewal_refused` | The new pass may not take the seat. The reason goes to the relay's log, never to the asker. | Unchanged |
| `405` / `408 timed_out` / `413 too_large` | Not a POST / body not in within 10 s / body over 16 KiB | Unchanged |
| `409 no_link` | This relay holds no line under that name | — |
| `429 too_many_renewals` + `retry-after` | Another renewal for this line was asked within the last 30 s, whatever its outcome | Unchanged |

A refusal never ends a line. Neither pass is logged; the log says only that a named line renewed or was refused, and why. The path exists only on a relay whose gate can renew (`gate.ts · renewLine`). On the registry's own mount, which has no such gate, `src/canvas.ts` doesn't answer the path at all.

## Install (systemd)

```sh
sudo apt install coturn                                      # TURN only; the package's own service is not used:
sudo systemctl disable --now coturn && sudo systemctl mask coturn
sudo useradd --system --no-create-home --shell /usr/sbin/nologin cookrew-relay
sudo install -m 0755 relay/dist/cookrew-relay.mjs /usr/local/bin/cookrew-relay
sudo install -d -m 0750 -g cookrew-relay /etc/cookrew-relay /etc/cookrew-relay/tls
sudo install -m 0640 -g cookrew-relay relay.json /etc/cookrew-relay/relay.json
sudo cp relay/deploy/cookrew-relay.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now cookrew-relay
cookrew-relay --health --config /etc/cookrew-relay/relay.json   # exit 0 healthy, 1 not
curl -s 127.0.0.1:9790/metrics                                  # lines, passes, keys, skew, cert end, turn
```

## TURN

The relay runs `turnserver` as its child process. coturn reads no file of its own. On every start the relay writes `turnserver.conf` (0600) into the service's runtime directory (`$RUNTIME_DIRECTORY`, i.e. `/run/cookrew-relay`; otherwise `<stateDir>/turn`) and starts `turnserver -c <that file>`. Nothing else goes on the command line, and the child gets only `PATH` from the relay's environment.

| Setting | Default | Notes |
|---|---|---|
| `turn.enabled` | `false` | `up --no-turn` runs without TURN regardless. |
| `turn.listenIp` | required when enabled | The box's private address. coturn listens there and on `127.0.0.1`, where the relay probes it. |
| `turn.relayIp` | `listenIp` | The address coturn relays from. |
| `turn.publicIp` | required when enabled | The address the internet reaches the box at. Written as `external-ip=<public>/<relay>`. |
| `turn.vpcCidr` | `null` | Denied as a peer, in addition to the fixed list below. |
| `turn.realm` | the host of `publicOrigin` | Letters, digits, dots and dashes. |
| `turn.port` / `turn.tlsPort` | `3478` / `5349` | Must differ, and both must lie outside the relay range. |
| `turn.minPort` / `turn.maxPort` | `49160` / `49999` | The relay range (UDP). |
| `turn.secretFile` | `<stateDir>/turn-secret` | coturn's `static-auth-secret`. Made 0600 on first start when missing. A file readable by anyone but its owner is refused. |
| `turn.ttlSeconds` | `900` (15 min) | How long a `/v1/turn` credential may open a **new** allocation (60–86400). coturn checks the expiry when a client first authenticates. It does not recheck it on a refresh, which uses the key derived then, so a call outlives the credential. The setting bounds how long a leaked or revoked credential is good for. A client asks again before each new connection or ICE restart. |
| `turn.userQuota` / `turn.totalQuota` | `16` / `400` | coturn's allocation quotas: per **account** (every device of an account shares one username tag; see below), and for the whole server. |
| `turn.maxBps` | `1500000` | Bytes per second per allocation (about 12 Mbit/s). |
| `turn.bpsCapacity` | `50000000` | Bytes per second for the whole server. Every allocation reserves `maxBps` of it, so at most `bpsCapacity / maxBps` allocations exist at once (about 33 at the defaults). |
| `turn.devicePerMinute` / `turn.accountPerMinute` | `10` / `30` | How many `/v1/turn` answers one device, and one account across its devices, get per minute. |
| `turn.binary` | `null` | Path to `turnserver`. When null, the relay looks beside the bundle, then on `PATH`. The unit sets `/usr/bin/turnserver`. |
| `turn.localCredentials` | `false` | **Single-machine testing only.** A loopback request with no pass gets credentials for the device `local`. Never set it behind a reverse proxy, because every request would then look loopback. |

**Always in the config.** These lines are always written, and no setting can remove them: `use-auth-secret`, `fingerprint`, `no-cli`, `no-tcp-relay`, `no-multicast-peers`, `no-tlsv1`, `no-tlsv1_1`, `no-software-attribute`, `no-rfc5780`, `no-stun-backward-compatibility`, `stale-nonce=600`, `log-file=stdout`, `simple-log`, the TLS pair from `tls.cert`/`tls.key`, and `denied-peer-ip` for each of:

0.0.0.0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.168/16, 198.18/15, 240/4, ::1, fc00::/7, fe80::/10 and ::ffff:0:0/96, plus `turn.vpcCidr`, plus the box's own `publicIp`, `relayIp` and `listenIp` if no range above covers them. The quota and bandwidth settings are written as `user-quota`, `total-quota`, `max-bps` and `bps-capacity`.

Each range is written as `first-last`, which every coturn reads. Every value is checked again before it is written, so no setting can add a line of its own.

**Supervision.**
- **Restart.** When coturn exits, the relay restarts it after 1, 2, 4 … 60 s. A run that lasted 60 s resets the wait to 1 s.
- **Probe.** Every 30 s the relay sends a STUN binding request to `127.0.0.1:<port>`. After five unanswered in a row, coturn is **failed**. The relay keeps serving its lines, `/v1/turn` answers `503 turn_unavailable` (`retry-after: 30`), and the next answered probe clears it.
- **Stop.** SIGTERM stops coturn with SIGTERM, then SIGKILL after 5 s.
- **Reload.** SIGHUP also sends coturn SIGUSR2 so it picks up a renewed certificate. A coturn that ignores SIGUSR2 dies and is restarted with the new pair.
- **Logs.** coturn's output becomes the relay's log, prefixed `turn:`, with the secret redacted.
- **Health.** `/metrics` shows `turn` (state, pid, version, restarts, last exit, probe). `/health` reports `turn: "starting" | "running" | "backoff" | "failed" | "off"` and stays `ok: true` while coturn is failed.

**Start refusals.** `up` (and `check-config`) exit **70** with one sentence when no `turnserver` is found or it is older than 4.6.0.

### `GET /v1/turn`

Served on the HTTPS listener. The caller is admitted exactly as on the relay path: a **caller** pass in `x-cookrew-session`. The rule for pages is also the same: no `Origin` is treated as an app, the console's origin gets CORS, and any other page gets 403. Responses:

- **404** when the relay runs without TURN.
- **401** without a valid caller pass.
- **429** `too_many_requests` with `retry-after` (seconds) when the device has had `turn.devicePerMinute` or the account has had `turn.accountPerMinute` answers this minute. Only a pass that verifies is counted, and a refusal by one limit spends nothing of the other.
- **503** `turn_unavailable` (`retry-after: 30`) while coturn is failed.
- **200** otherwise:

```json
{ "iceServers": [{ "urls": ["stun:<host>:3478", "turn:<host>:3478?transport=udp", "turns:<host>:5349?transport=tcp"],
                   "username": "1764345600:4d6f93863396c4a5", "credential": "…" }],
  "username": "1764345600:4d6f93863396c4a5", "credential": "…", "ttlSeconds": 900 }
```

The `username` is `<expiry unix s>:<16 hex of HMAC-SHA256(secret, "cookrew-turn-account:" + account)>`. The tag is the same for every device of an account and every request. coturn counts `user-quota` under the part after the `:`, so the quota is per account. Nobody reading coturn's logs learns which account a tag belongs to. The `credential` is `base64(HMAC-SHA1(secret, username))`, which coturn's `use-auth-secret` recomputes. The secret itself is never sent.

### On a Debian/Ubuntu box

1. Install coturn and keep its own service from running: `sudo apt install coturn && sudo systemctl disable --now coturn && sudo systemctl mask coturn`. Check `apt-cache policy coturn` and `turnserver --version` first. The relay refuses anything older than 4.6.0, and some older releases still ship 4.5.x.
2. In `relay.json`, set `turn.enabled: true`, `turn.listenIp` (the private address on `ip -4 addr`), `turn.publicIp` (the elastic or public IP) and `turn.vpcCidr` (the VPC's CIDR). Leave the rest at the defaults.
3. Install the unit from `relay/deploy/`. It sets `COOKREW_RELAY_TURN_BINARY=/usr/bin/turnserver`. Run `sudo -u cookrew-relay cookrew-relay check-config --config /etc/cookrew-relay/relay.json`. It must say `turn: coturn 4.6.x at /usr/bin/turnserver`.
4. Open these ports in the cloud security group and in any host firewall: **3478/udp** (and 3478/tcp if TURN over TCP is wanted), **5349/tcp** (TURNS), and **49160-49999/udp** (the relay range).
5. Restart with `sudo systemctl restart cookrew-relay`, then check `curl -s 127.0.0.1:9790/health` until it reports `"turn":"running"`.

## Certificate renewal

The relay doesn't run ACME. Port 80 only issues redirects, so use a DNS-01 challenge. Install the renewed pair readable by the relay's group, then reload. A reload swaps the certificate for new connections without dropping any line, and passes the new pair on to coturn. If the new pair doesn't load, the relay keeps the old one and reports `tls.lastReloadError` in `/metrics`.

`/etc/letsencrypt/renewal-hooks/deploy/cookrew-relay`:

```sh
#!/bin/sh
set -e
install -m 0640 -g cookrew-relay "$RENEWED_LINEAGE/fullchain.pem" /etc/cookrew-relay/tls/fullchain.pem
install -m 0640 -g cookrew-relay "$RENEWED_LINEAGE/privkey.pem"   /etc/cookrew-relay/tls/privkey.pem
systemctl reload cookrew-relay
```

## Licences

`cookrew-relay --licenses` prints the relay's MIT licence and coturn's BSD-3-Clause licence. coturn is the TURN server the relay supervises. The same text is written to `dist/LICENSES.txt`.
