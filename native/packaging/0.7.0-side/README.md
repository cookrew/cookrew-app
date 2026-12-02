# Cookrew MyGo.app: the side copy (P9's `_side` bundle, packed here)

```
npm run dist:mac:side                         # → release-side/Cookrew-MyGo-<v>-arm64-mac.zip
COOKREW_VERSION=0.7.0 npm run dist:mac:side    # a named version
```

The same bundle as the release — the same electron-builder config, the same daemon in
`app.asar`, the same graft (`scripts/mygo-graft.cjs`) — with three things changed
(`scripts/pack-side.mjs`):

| | |
|---|---|
| `CFBundleIdentifier` | `dev.cookrew.app.side` — what makes it a side copy: `native/connect_desktop.go` · `sideBundle()` reads it |
| `productName` | `Cookrew MyGo` — the app, its executable, its menus |
| its own state | daemon userData `~/Library/Application Support/cookrew-side`, prefs beside it, single-instance lock `Cookrew MyGo` |

It is not a release asset: it is written to `release-side/` (git-ignored), with
`Cookrew-MyGo-` in the zip's name, never published (`--publish never`).

## Verified beside the Cookrew in use (2026-12-02, 0.7.0)

With `/Applications/Cookrew.app` **0.6.111 (Electron) running** and the owner's live work in
it (shot 02), the side app unpacked to `/tmp/p8side` opened its own window (shot 01) and
answered

```
GET 127.0.0.1:18831/debug/state
{"app":"Cookrew","shell":"mygo","version":"0.7.0","pid":16436,
 "exe":"/tmp/p8side/Cookrew MyGo.app/Contents/MacOS/Cookrew MyGo",
 "ui":"ok","screen":"app","machines":2,"window":{"visible":true,"minimized":false}}
```

- Two windows at once: the app in use 1600×1000 at (64,33), the side copy 1180×760 at (274,114).
- The app in use kept its four processes and its window; `~/Library/Application Support/Cookrew`
  kept its own mtime (08:32) — the side wrote nothing there.
- The side keeps its own daemon userData and its own `first-run.json` in
  `~/Library/Application Support/cookrew-side`; the daemon booted Live
  (`COOKREWD_RELEASE=1`, `COOKREWD_USER_DATA=…/cookrew-side`).
- The trial was launched with `COOKREW_MULTIPLEXER=direct` **for this test only**, so it could
  not reach the owner's live herdr session at all.

## Open: the ACCOUNT is still shared

`~/Library/Application Support` is the daemon's userData; the owner's **account, machine keys,
workspaces and the agents registry live in `~/.cookrew`** (`homedir()`, 91 call sites in
`src/main`), which the side copy reads as well: shot 01 shows the app in use's eight
workspaces, and its window carries the owner's account handle. So "another account" does not
hold yet — signing in or out in one app rewrites `~/.cookrew/account.json` for both.

Reading it is harmless (the side wrote nothing: `agents.json`'s newest rows are the app in
use's own cards), but two daemons on one registry is the class of thing that once closed the
live fleet's panes.

What it needs, for whoever owns the daemon's state (P9): one state root,
`cookrewHome()` = `process.env.COOKREW_HOME ?? ~/.cookrew`, used at those call sites (and the
handful of Go reads in `native/`), and `sideBundle()` passing
`COOKREW_HOME=~/Library/Application Support/cookrew-side/cookrew-home` to its daemon — leaving
`HOME` real so the agents keep their own logins and git.
