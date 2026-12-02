# The Electron shell, feature by feature, against the native one

What `src/main` (and `src/main/shell`) leans on Electron for, and where each
stands now that the window, the app menu and the menu bar item are MyGo's and
everything else runs in cookrewd (`src/main/daemon`, no window, no screen).

**已有** — the native app does it already. **本次** — done in this round: the
daemon's asks cross the owner link as `$shell:*` (`electron-shim.ts`), and
`native/core/shell` + `native/shell_desktop.go` do them. **要做** — the daemon
cannot do it (it has no window, no keystore, no screen); it needs the app's
hands, and the plan is noted. **现版已不用** — nothing calls it.

| Feature | Where | Native | Notes |
|---|---|---|---|
| Window, title, size, min size | shell/index.ts · createWindow | 已有 | `mygo.NewWindow`; `titleBarStyle: hiddenInset` is the window's own (WindowOptions) |
| Window bounds remembered | window-state.ts | 已有 | `StateKey: "main"` |
| Window shown / hidden (QA runs) | `COOKREW_SHELL_HIDDEN` | 已有 | a QA run hides the window itself |
| App menu (Edit, ⌘C/⌘V, ⌘Q) | Electron's default | 已有 | MyGo installs the macOS default menu (app, File, Edit, View, Window) when the app sets none |
| ⌘W closes the topmost card | shell · appShortcuts → `app:cmd-w` | 要做 | MyGo's ⌘W closes the window; the app needs a shortcut that closes the topmost closeable thing first (one handler in the Go view) |
| Single instance, second launch focuses | shell · requestSingleInstanceLock, `second-instance` | 本次 | `oneInstance()` (name "Cookrew"; a sandbox run is its own), `app.OnSecondInstance` → the daemon's and the window's |
| Quit waits for the daemon's drain | shell · afterDaemon (15 s) | 本次 | `quitsWithTheDaemon()`: leash, wait, 15 s limit |
| Daemon gone → say so, then quit | shell · daemonGone | 本次 | logged at the next launch; the window stays (the Electron shell showed an error box — a sheet in the Go view is the next step) |
| Menu bar item for remote control | remote-tray.ts (Tray, Menu) | 本次 | `$shell:tray` → `mygo.NewTray`; rows, Stop included, click back as `$shell:tray-click` |
| Desktop notifications (agents, account) | index.ts · notifier, requests | 本次 | `$shell:notify` → `mygo.NewNotification`; click/failed back by id → `$shell:notification` |
| Notifications quiet while focused | notifier · focused | 本次 | the shim answered "focused" forever, so none ever went out; the window's focus now goes over the link (`window focus/blur`) |
| Dock icon from the bundle | index.ts · app.dock.setIcon | 已有 / 要做 | a bundle's icon is the bundle's (已有); a run from a checkout has none (fine) |
| Dock menu, dock badge, `setBadgeCount` | — | 现版已不用 | not called (`setBadgeCount` is 0 hits; app.dock only for the icon) |
| Global shortcuts | — | 现版已不用 | `globalShortcut` is not imported |
| Login items | — | 现版已不用 | `setLoginItemSettings` is not called |
| cookrew:// links (register, open-url, argv) | index.ts · registerDeepLinkScheme, `open-url`, deepLinkInArgv | 本次 | the app registers the scheme from its bundle, and hands over its launch link; `OnOpenURL` → `$shell:open-url` → main's own handler |
| powerMonitor (sleep, wake, lock, unlock) | index.ts | 本次 | `mygo.Power` → `$shell:power` |
| powerSaveBlocker (keep awake) | index.ts, mobile-server.ts | 已有 | the shim runs `caffeinate`, bound to the daemon's life |
| shell.openExternal / showItemInFolder | many | 已有 | the shim runs `/usr/bin/open` |
| clipboard | page-copy.ts, use-source-electron | 已有 | the shim runs pbpaste/pbcopy |
| Folder / file pickers | shell · LOCAL_HANDLERS | 已有 | the Go window's `mygo.Dialog.Open`, wired in main.go |
| Message boxes (restart, unlock, over-limit) | index.ts · dialog.showMessageBox | 要做 | the daemon refuses to answer for a person (rightly). The restart's question already lives in the Go view (remote_rows.go · restartAsk); the unlock sheets and the payment boxes are theirs to move. `$shell:` has no request/answer frame today: either those move to the Go view (preferred, they are UI) or the owner link gains a daemon→owner invoke |
| Touch ID | systemPreferences.promptTouchID | 要做 | the daemon has none; unlock's Touch ID must be asked in the app (a Go sheet), then the answer handed to the daemon |
| Screen Recording / Accessibility status | systemPreferences.getMediaAccessStatus, isTrustedAccessibilityClient | 要做 | answered by the daemon for the wrong process: the app that needs the grants is now the Go app. MyGo has permissions; remote-rows must read them through the app |
| Desktop screen capture (remote control, replays) | use-source-electron, desktopCapturer, screen, capture-host.ts | 要做 | needs a window to capture with; the Go app captures (`Window.CapturePage`, `Screen` API) and the frames go to the daemon (the cast path already takes frames) |
| Window snapshots (`workspace:snap`, the phone's app shot) | index.ts · WorkspaceShots, captureWindow | 要做 | the wall's pictures are of the owner window: the Go app has `Window.CapturePage`. Same missing piece as message boxes: a daemon→app request |
| Browser cards (webviews, per-card sessions, the cookie vault) | session.fromPartition, webRequest, card-cookie-vault.ts | 要做 | the cards themselves are the Go app's now (MyGo WebView); the daemon's half — the partition, the guard, the vault — needs a story: either the Go app takes the cookies (MyGo Cookies/Session) or the daemon keeps them over a windowless profile |
| `cookrew-machine://` guest pages | machine-guest-install.ts (protocol, session) | 要做 | a daemon has no page to serve; P6 made the guest door a fetch relay over the link, and the Go app must register the scheme |
| Encoder / capture / settings-guide windows | cast-encoder-window.ts, capture-host.ts, settings-guide-window.ts | 要做 | each builds a second BrowserWindow, which the daemon refuses: the Go app owns these, or the daemon answers without them (the encoder is the largest) |
| **safeStorage (sealed secrets)** | index.ts, card-cookie-vault, secrets-seal.ts | **要做（blocker）** | the daemon's shim answers "not available": an account token, the remote switch's memory and the cookie vault cannot be sealed. The key is the keychain item "Cookrew Safe Storage", whose ACL names the *Electron* app's code (secrets-seal.ts measures this). A MyGo bundle has another identity, so reading it is a prompt at best. Options, for the owner: (1) the Go app seals and unseals, and the daemon asks it over the link (needs a request/answer frame); (2) the daemon implements Chromium's `v10` AES format over the same keychain item, accepting the one-time keychain prompt and a migration for existing files; (3) a fresh keychain item for MyGo, with a migration that re-seals what the Electron build wrote while it is still installed. Not done here: shipped unverified crypto, or a prompt on the owner's screen that I cannot test without their Mac |
| Crash: renderer gone, guard panel | shell · render-process-gone, shell_notices.go | 已有 | the Go view's crash panel; the daemon's own crash is `daemonGone` |
| Auto-update | update-check.ts, update-install.ts | 本次 | `native/core/update` installs from latest-mac.yml (signature, team, requirement, sha512), the ⋯ menu drives it, and main keeps the check under `COOKREWD_UPDATES=1` |

## What packaging (P8) has to line up

- The app bundle runs the Go binary at `Contents/MacOS/Cookrew`; the daemon
  entry is `Contents/Resources/app/out/daemon/index.js` (or wherever P8 puts
  `OUT/daemon/index.js`), and `connect_desktop.go` finds it from the
  executable's directory today (`repository()` searches upwards for
  `out/daemon/index.js` and needs `-repo` otherwise).
- The daemon runs on the Electron binary still (`opts.Runtime =
  electronBinary(repo)`), because node-pty is built for Electron's ABI. The
  bundle must carry `Electron.app` (or P8 rebuilds node-pty against plain
  Node), and the updater's team check covers whichever binary ships.
- The app's bundle identifier and name must stay `dev.cookrew.app` / `Cookrew`:
  the updater checks the identifier, and the keychain item is per app name.
