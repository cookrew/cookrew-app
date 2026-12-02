# QA of the packaged MyGo app (0.7.0), before it ships beside the Cookrew in use

Run: `native/packaging/qa-0.7.0.sh "<Cookrew MyGo.app | Cookrew-MyGo-*.zip>"`.
It refuses any bundle whose identifier is not `dev.cookrew.app.side` (the side copy's own
userData is what keeps the owner's account and workspaces out of reach), unpacks a zip to a
temp folder, and starts every daemon isolated: its own HOME, TMPDIR, userData and ports.
Every account it makes lives on a loopback registry in a temp folder. It never touches
`~/.cookrew`, `~/Library/Application Support/cookrew`, `/Applications/Cookrew.app` or the
Cookrew in use, and it commits no credentials (usernames are `qa-<random>`, passwords random
per run).

Last run: 2026-12-02 12:52, side bundle 0.7.0 (built by P8 from `mygo/P8-console` 7eb1ebe9 +
`mygo/P9-e2e` 3a2aaf52), macOS 26 (arm64). `QA PASSED`.

## Covered, and what it actually did

| flow | how | result |
|---|---|---|
| first start | the bundle under `-sandbox`, read the release smoke's own view: `GET /debug/state` | `ui ok`, `screen first-run`, window visible; capture `qa-first-run.png` shows "Let's check this computer" |
| fresh install, signed out | the bundle's **own asar daemon** (`Contents/Resources/app.asar/out/daemon/index.js`) launched over its owner link against a fresh local registry | `account:status` has no username, no registry mismatch |
| registration (`account:claim`) | same link, `account:claim {username,password,name}` | account created on the local registry; status carries the username |
| workspace | `CreateWorkspace` through the daemon, then `window:get` | the workspace is listed |
| pairing | `account:joinCode` (desktop pair code, minted under the password) then a **second isolated daemon** `account:join {code}` | second device is on the same account; the first stays |
| sign out | `account:signOut {password}` | first device's status has no username; the second still has it |
| signing back in | `account:signIn` → the registry asks for a second factor (a device was just approved) → `account:resumeCode {factor: recovery}` with a code minted before the sign-out | the account is back on the device |
| restart persistence | daemon stopped (leash dropped, drains), a **new** daemon on the same userData | account still there, workspace still listed |

## Observed, worth a look (not failures)

- **A device that joined by a pair code reports `passwordPending: true`** until the password is
  typed on it (no local unlock verifier). Expected by design (D8), noted so nobody reads it as
  a broken session.
- **After a recovery-code sign-in the daemon reports `sessionExpired: true` as well**
  (`passwordPending: true`). The account is right and survives a restart, but a Mac that comes
  back this way may show "sign in again" styling until a password is typed here. Flagged to
  P9/the account owner; not changed by this QA.

## Not covered by this script (honest gaps)

- **UI-level account, pairing, console and room flows.** The window was only read at first
  start; clicking through claim/pair/rooms/browser cards needs `-sandbox`'s drive hooks, and
  those run against a daemon whose registry is the isolated `127.0.0.1:9` — a real registry
  cannot be pointed at a sandbox run without a change to `daemon.Isolated`. Flow coverage for
  those screens lives in the Go UI tests (`app/*_flow_test.go`, `TestRealCookrewd*`) and in
  P6/P7's room e2e, not in this packaged run.
- **The side copy's isolation of `~/.cookrew`.** The bundle's own userData is separate, but
  the daemon still reads `~/.cookrew` (account, machine keys, agents registry) as the app in
  use does. P8's `0.7.0-side` README has the fix (`COOKREW_HOME`); until it lands, "another
  account" is not true for the side copy and this QA keeps every account on isolated userData
  instead of exercising that.
- **A real phone pairing end to end** (relay, seal, console page) — needs a device and the
  production registry; out of scope for a packaged desktop QA.
- **The Electron app's data** is measured, not assumed: the script fingerprints
  `~/.cookrew/{account,agents}.json` and `~/Library/Application Support/cookrew/{window-state,shell-prefs}.json`
  (sha256 + mtime) before and after, and fails if any changed. Last run: identical.
