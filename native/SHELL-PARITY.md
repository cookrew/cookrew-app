# The Electron shell, feature by feature, against the native one

What `src/main` (and `src/main/shell`) leans on Electron for, and where each
stands now that the window, the app menu and the menu bar item are MyGo's and
everything else runs in cookrewd (`src/main/daemon`, no window, no screen).

**The second way over the link.** The owner link carried the renderer's IPC one
way (invoke, send, window events) and the owner's answers only to its own
invokes, so everything that needs the app's *hands* had no route. It now carries
the daemon's own **ask** (`owner-link.ts` · `ask`, answered with `reply`;
`core/shell` · `Ask`), and the app answers on its own goroutine: a screen frame,
its window's picture, a question only a person can answer.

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
| Daemon gone → say so, then quit | shell · daemonGone | 本次 | the window stays and the crash sheet asks then (app/crash_sheet.go, P10): the exit code/signal + the log's last 200 lines become a report, sent only if the person says so |
| Menu bar item for remote control | remote-tray.ts (Tray, Menu) | 本次 | `$shell:tray` → `mygo.NewTray`; rows, Stop included, click back as `$shell:tray-click` |
| Desktop notifications (agents, account) | index.ts · notifier, requests | 本次 | `$shell:notify` → `mygo.NewNotification`; click/failed back by id → `$shell:notification` |
| Notifications quiet while focused | notifier · focused | 本次 | the shim answered "focused" forever, so none ever went out; the window's focus now goes over the link (`window focus/blur`) |
| Dock icon from the bundle | index.ts · app.dock.setIcon | 已有 / 要做 | a bundle's icon is the bundle's (已有); a run from a checkout has none (fine) |
| Dock menu, dock badge, `setBadgeCount` | — | 现版已不用 | not called (`setBadgeCount` is 0 hits; app.dock only for the icon) |
| Global shortcuts | — | 现版已不用 | `globalShortcut` is not imported |
| Login items | — | 现版已不用 | `setLoginItemSettings` is not called |
| cookrew:// links (register, open-url, argv) | index.ts · registerDeepLinkScheme, `open-url`, deepLinkInArgv | 本次 | the app registers the scheme from its bundle, and hands over its launch link; `OnOpenURL` → `$shell:open-url` → main's own handler |
| powerMonitor (sleep, wake, lock, unlock) | index.ts | 本次 | `mygo.Power` → `$shell:power` |
| powerSaveBlocker (keep awake) | index.ts, mobile-server.ts | 已有 / 本次 (Windows) | Mac: the shim runs `caffeinate`, bound to the daemon's life. Windows: the shim asks the app (`$shell:keep-awake`), which holds one system power request per blocker (`mygo.Power.KeepAwake`, listed by `powercfg /requests`) and lets every one go when the daemon ends |
| shell.openExternal / openPath / showItemInFolder | many | 已有 / 本次 (Windows) | Mac: the shim runs `/usr/bin/open`. Windows: the shim asks the app (`$shell:open`), the last gate before ShellExecute, which runs programs and starts whatever claims a scheme, so the app decides (`core/shell` · open.go): openExternal takes http, https and mailto (no attachment) links, and a file: link only to a type `canonicalExternalUrl` renders, handed over as that document's path (`TestTheFileTypesAreTheOnesExternalURLsOpen` keeps the two lists one); openPath a folder or such a document; showItemInFolder anything that is there. Every other scheme, type and path (`\\server`, a stream, `calc.exe.`) is refused, saying why |
| clipboard | page-copy.ts, use-source-electron | 已有 | the shim runs pbpaste/pbcopy |
| Folder / file pickers | shell · LOCAL_HANDLERS | 已有 | the Go window's `mygo.Dialog.Open`, wired in main.go |
| Message boxes (restart, unlock, over-limit) | index.ts · dialog.showMessageBox | 本次 | over the ask: the daemon puts the question, the app shows its own dialog (`core/shell` · `Message` → `mygo.Dialog.Message`) and answers with the button. The Go view's own sheets (remote_rows.go · restartAsk) stay where they are; the boxes main draws now reach a person |
| Touch ID | systemPreferences.promptTouchID | 已做 | asked of the app, which has the identity to present the system's sheet: LocalAuthentication through cgo (`touchid_darwin_cgo.go`), `$shell:touchid` {op: available \| prompt}. `canPromptTouchID` is a 5 s cache warmed at connect; `promptTouchID` resolves on a finger and rejects on a cancel, a wrong finger or no sensor. A build without cgo says no, and unlock offers the password |
| Screen Recording status | systemPreferences.getMediaAccessStatus | 本次 | asked of the app, which holds the grant: one pixel is captured, and refused without it (`core/shell` · `ScreenRecording`). A 5 s cache, since main reads it synchronously |
| Accessibility status | systemPreferences.isTrustedAccessibilityClient | 要做 | still false: nothing in MyGo answers for the Accessibility grant, and probing it from a daemon silently would be a guess. The remote desk's row needs it before remote control can be offered honestly |
| Desktop screen capture (remote control, replays) | use-source-electron, desktopCapturer, screen | 本次 | the app captures (`native/shell_screen.go`: `/usr/sbin/screencapture` at device pixels, fitted with x/image), and the shim's `desktopCapturer.getSources` / `screen.getAllDisplays` answer from it — the cast path takes the JPEGs as they are. A display that cannot be read keeps its place, empty. **Not yet verified with the grant**: this shell has no Screen Recording, so `TestGrabScreen` skips; every other piece (decode, fit, JPEG, the link) is tested. `capture-host.ts` (cameras/windows) is still 要做 |
| Window snapshots (`workspace:snap`, the phone's app shot) | index.ts · WorkspaceShots, captureWindow | 本次 | over the ask: the app pictures its window (`Window.CapturePage`), the bridge crops it to the canvas' rect and fits it to the width the wall draws (`maxWidth`), and answers a JPEG. `WorkspaceShots` now asks for the width instead of resizing afterwards: the daemon cannot decode a bitmap. `TestRealCookrewdWindowShot` presses it on a real daemon (860×516 JPEG, where the wall keeps them) |
| Browser cards (webviews, per-card sessions, the cookie vault) | session.fromPartition, webRequest, card-cookie-vault.ts | 要做 | the cards themselves are the Go app's now (MyGo WebView); the daemon's half — the partition, the guard, the vault — needs a story: either the Go app takes the cookies (MyGo Cookies/Session) or the daemon keeps them over a windowless profile |
| `cookrew-machine://` guest pages | machine-guest-install.ts (protocol, session) | 要做 | a daemon has no page to serve; P6 made the guest door a fetch relay over the link, and the Go app must register the scheme |
| Encoder / capture / settings-guide windows | cast-encoder-window.ts, capture-host.ts, settings-guide-window.ts | 要做 | each builds a second BrowserWindow, which the daemon refuses: the Go app owns these, or the daemon answers without them (the encoder is the largest) |
| **safeStorage (sealed secrets)** | index.ts, card-cookie-vault, secrets-seal.ts | 本次 | the app makes one key and keeps it in the **login keychain**: generic password, service the app's bundle identifier (`dev.cookrew.app`; a side build `dev.cookrew.app.side` gets its own), account `secrets`, 32 random bytes, read and written through the Keychain **API** (cgo, `native/keychain_darwin_cgo.go`) — a CLI read prompts every time, measured, even with the item trusting this binary. `$shell:seal` / `$shell:unseal` answer base64 of AES-GCM there; the daemon's `safeStorage` asks for the key once (`$shell:secrets` · key) and seals with `node:crypto` in the same format, because main's sealing calls are synchronous. A value the Electron build sealed opens with another key: the app says "stored by an older Cookrew", `secrets.read` answers null (`unreadable`), and `cookrew secret read` names it — enter it again. `cookrew secret list/read` still exports the old values while the old build is installed |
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
- The app binary must be built **with cgo** (`go tool mygo build` with
  CGO_ENABLED unset): the keychain key is read through the Security framework
  (keychain_darwin_cgo.go). A build without it loads and runs, and refuses to
  seal (`native/keychain_darwin_nocgo.go`), which shows up as "this key was
  sealed by another Cookrew" — check `cookrew secret put` in the smoke.
- The app's bundle identifier and name must stay `dev.cookrew.app` / `Cookrew`:
  the updater checks the identifier, and the keychain item is per app name.
