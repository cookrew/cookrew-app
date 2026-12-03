# Windows without Electron (the W track)

Owner, 2026-12-03 10:40: Windows drops Electron too. Target: **0.8.0**.
The Mac drops it first, in 0.7.4 (P8: `cookrewd` is Node 24.19.0; Electron's runtime is gone).

## The shape: the Mac build after P8, on Windows

    Cookrew.exe       the MyGo app (`go tool mygo build -platform windows/amd64`, native/)
    cookrewd.exe      Node 24.19.0 win-x64, pinned and sha256-checked, running out/daemon
    ghostty-vt.dll    the terminal (mygo plugins/terminal, pinned sha256)
    resources\…       the daemon's code and node_modules (node-pty's win32 prebuild)

electron-builder keeps making the NSIS installer and the portable exe (same appId, same
install directory, same %APPDATA%\Cookrew), so the last Electron build's electron-updater
installs the first MyGo build like any other update. Between packing and signing a graft
swaps what the folder runs, as scripts/mygo-graft.cjs does on the Mac.

## Facts (10:47; corrected 11:05; 11:52)

- `GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build ./...` in native/ stops at
  core/daemon/daemon.go:65 `syscall.Socketpair` (the owner link is a socketpair handed to
  cookrewd as fd 3, and os/exec has no ExtraFiles on Windows). A package that fails hides
  its importers' errors: with that line overlaid (`go build -overlay`, and
  `-gcflags='github.com/cookrew/cookrew-app/native/...=-e'`) package main has 6 more, 7 in all:
  connect_desktop.go:370 and :416 SIGUSR1/SIGUSR2 (W1), shell_secrets.go:170-171
  keychainAPIRead/keychainAPIAdd (W2), shell_screen.go's accessibilityTrusted/accessibilityAsk (W5).
  All seven are answered (11:45): 4c1f920e and 624d69f8 (W1), 3c0ff320 (W2), 207ba087 (W5).
  With them in place of the CI stand-ins, `go build ./...` and `go vet ./...` pass for
  windows/amd64 and windows/arm64 (P3, on wip/win/p9); W1 puts them together on
  origin/wip/win/base.
- The windows-2022 runner has an interactive desktop (session 2, 1024×768, Hyper-V video,
  no GPU), and a MyGo window draws whole there (run 47028340577): a screenshot is a test.
- MyGo v0.10.0 has a Windows backend (internal/windows, 37 files, no cgo), an NSIS installer
  and updates. libghostty-vt ships windows-amd64 and windows-arm64 DLLs. node-pty has
  win32-x64 and win32-arm64 prebuilds (N-API). MyGo has no screen capture and no input
  injection on Windows.
- The app answers 13 `$shell:` asks (core/shell/shell.go): capture dialog grant identity
  notification open-url power screen seal second-instance secrets tray-click unseal.
  Keychain and AX exist for darwin only; the only non-darwin files are
  core/crash/sysver_other.go and core/update/swap_other.go. 14 `runtime.GOOS` branches.
- The Electron Windows build is a preview (portable + NSIS) with "no session persistence"
  (electron-builder.yml:137), no remote desktop (remote-desk.ts shares mac or linux only),
  no tray, no cookrew CLI (cli-transport.ts: none on win32), and a frameless main window
  (hiddenInset) with no caption buttons. By the code its terminals cannot start either
  (pty.ts runs `$SHELL`, else /bin/zsh). About 2 Windows downloads per release; latest.yml
  is fetched once per release.
- There is no Windows machine here. Windows tests run on GitHub's windows-2022 runners
  (the repository is public, so the minutes are free).

## Rules for every W lane

- Windows tests run on CI, not on this Mac. Locally: cross-compile (windows/amd64 and
  windows/arm64), `go vet`, and the tests that do not need Windows. To run the Windows
  workflow, merge `origin/wip/win/base` (W1 keeps it: mainline, W1, and the lanes' compile
  fixes, never a stand-in) and push your lane to `wip/win/<lane>`
  (`git push origin HEAD:wip/win/p5`). Never push dev or main.
- The Electron Windows build keeps working until 0.8.0 ships: nothing may change what
  `npm run dist:win` produces or how it behaves, unless the row says so.
- The Mac build does not change behaviour. Every Windows path sits behind GOOS or
  `process.platform`, and the daemon knows it runs under MyGo by `COOKREWD=1`.
- No releases. Report commit ids to the coordination thread. `npm run typecheck` is part of
  every lane's checks: vitest does not type-check.
- Machine rules as before: the e2e lock (/tmp/crn-e2e.lock), no launch loops, one windowed
  sandbox at a time, never the owner's app or account, never start Electron from
  ~/.cookrew/staged/*/previous.app, clean up only paths you recorded, no globs over /tmp/crn-*.
- A card's Chrome started with a HOME that is not the account's puts "Keychain Not Found" on
  the owner's desktop at every start (24 of them 10:35–11:02, one more at 11:33 from a test
  that started Chrome itself). Every place that starts Chrome asks
  src/main/chrome-keychain.mjs and adds `--use-mock-keychain` for such a HOME (P2's 2eff1b71,
  P4's f88e29b4, guarded by tests/chrome-keychain-guard.test.ts). Until both are in mainline,
  cherry-pick them before any e2e that starts Chrome here, and after each run
  `/usr/bin/log show --last 15m --predicate 'process == "authd" AND eventMessage CONTAINS "loginKC"'`
  must print nothing.

## Rows

The coordinator edits the rows (lanes editing neighbouring lines conflict on merge). A lane
keeps its details in its own file (native/WINDOWS-W3.md, native/WINDOWS-W4.md, …).

| Row | Lane | Scope | Done when | Status |
|---|---|---|---|---|
| W1 core | P9 | The Windows workflow: `wip/win/**` and dispatch; build the app for windows/amd64 and arm64; native `go test` on windows-2022; a real cookrewd e2e with Node win-x64; screenshots as artifacts. The owner link on Windows (a named pipe with a random name and a current-user ACL; the leash stays stdin). The daemon dies with the app (a job object), Chrome and ptys with it. The Bundle and runtime lookup for the Windows layout. The cookrew CLI on Windows (a named pipe for the current user only, under COOKREWD=1). The sandbox hooks (connect_desktop.go SIGUSR1/SIGUSR2: shots and drive.txt) by another trigger on Windows: they are how the runner screenshots and drives the app. The shared base origin/wip/win/base: mainline, W1 and the lanes' compile fixes, never a stand-in, built and vetted for windows/amd64 and arm64 before each push. | On the runner the app starts with its daemon, a terminal round trip passes (W3's PowerShell pane), and a screenshot is uploaded. | runner desktop proven (run 47028340577); named pipe and job object (4c1f920e); Windows layout and named-event hooks (624d69f8); the base next |
| W2 services | P10 | For 0.7.4 on the Mac: the shipped daemon never got COOKREWD_SHELL=native, so in 0.7.0–0.7.3 no `$shell:` service reached it (notifications, tray, secrets, links, power, identity), and the bundle did not declare cookrew-machine:// (b8635e64); a notification's click reached the daemon twice, a failed keychain read replaced the key, a second launch reached main twice (42f91d27, 6655f501, b1b48469). Next, 0.7.5 on the Mac: the values the Electron build sealed under "cookrew Safe Storage" (the secrets, the card cookie vaults) opened once, on the person's say, and sealed again with the app's key; the Electron Windows build's as well (its key DPAPI-sealed in %APPDATA%\Cookrew\Local State, values v10 AES-256-GCM). Then every `$shell:` ask on Windows: secrets (the Credential Manager), notification (toast), open-url, dialog, power, second-instance, tray-click, identity, capture (Window: w.CapturePage) and grant's ask layer (W5 answers screen recording and AX). cookrew:// and cookrew-machine:// registration (HKCU\Software\Classes). crash sysver for Windows. The shim's Mac-only commands on win32: shell.openExternal and openPath (`/usr/bin/open`), keep-awake (caffeinate). | Every ask has a Windows answer with a test on the runner. | Mac part in 0.7.4 (b8635e64, 42f91d27, 6655f501, b1b48469); Windows secrets (3c0ff320); identity, open-url, second-instance, sysver (b9079685, on mygo/P10-reports) |
| W3 input | P5 | IME (Microsoft Pinyin through the imeText wrappers); shortcuts ⌘ to Ctrl, in keys and in labels; fonts (Segoe UI, Microsoft YaHei UI, Segoe UI Emoji as fallbacks); per-monitor DPI; the terminal on Windows (ghostty-vt.dll, ConPTY, Ctrl+C copy or interrupt, paste); the daemon's clipboard on win32 (the shim runs pbcopy and pbpaste). The key table is native/WINDOWS-W3.md and native/app/w3_keys.go: ⌘ is Ctrl, but where a terminal or a text box owns a Ctrl key the app's key is Ctrl+Shift (close the topmost card: Ctrl+Shift+W); Alt and F10 open the menu only away from a terminal or a text box. Panes run PowerShell (pwsh where installed) over ConPTY, under MyGo only; where the execution policy is Restricted the pane's own process gets RemoteSigned, never Bypass, and a policy someone set is left as it is. | Chinese typed into a prompt and into a terminal arrives intact, and a program's Chinese output reads back intact (runner tests); labels say Ctrl. | keys (4825b891); PowerShell panes (3d5f42a0); fonts and IME next |
| W4 window | P7 | The window on Windows: caption buttons (drawn by the app, the one deliberate difference from the Electron build), snap, dark title bar, minimum size; the app menu's items reachable without a menu bar, with W3's keys; taskbar and jump list; the tray icon and its menu (MyGo draws no tray item without an icon, and then its left click does nothing); several monitors. Every way the window closes (the button, Alt+F4, the taskbar, shutdown or sign-out) quits through quitsWithTheDaemon. Details: native/WINDOWS-W4.md. | Screenshots match the Electron Windows build on the runner, row by row, the caption buttons aside. | plan agreed (11:15); window and header first |
| W5 remote | P3 | Remote desktop from and to a Windows machine. New, not a port: the Electron Windows build never had it. native/core/desk (GDI BitBlt capture, SendInput, the secure desktop read as locked, an elevated foreground window said so rather than failing silently); `$shell:screen` (Displays, Frames, Rect, grab) and ScreenRecording on Windows; the new `$shell:input`; ax_windows.go (accessibilityTrusted, accessibilityAsk). | A phone watches and drives a Windows desktop (runner test), or a written gap with a plan. | ax_windows.go (207ba087); core/desk, `$shell:input` and the Windows Frames/Rect (163eb0b4); the TS side next |
| W6 package | P8, after 0.7.4 | The Windows graft (Cookrew.exe is MyGo, cookrewd.exe is Node, Electron's runtime removed); NSIS and portable; Electron 0.7.x to 0.8.0 through electron-updater; check-mygo-bundle for Windows; sizes; the uninstaller removes the cookrew:// and cookrew-machine:// keys under HKCU\Software\Classes that name our exe, and no others. Artifact names and the feed agreed with W6b. | On the runner an Electron build updates itself to the MyGo build. | queued (after the Mac's 0.7.5 trim, 9c1e6ea7) |
| W6b updates | P6 | The MyGo app's own updater on Windows (native/core/update: today feed.go, install.go and swap_darwin.go for the Mac, swap_other.go elsewhere): the feed (latest.yml), the download checked against the feed's sha512 (and against Authenticode if the Windows build is signed: find out), the NSIS installer run silently or the exe swapped in place, the relaunch; a failed update leaves the old build running. | On the runner a MyGo build updates itself to the next one. | open |
| W7 QA | P1, once W1–W6 run | The Electron Windows build against the MyGo Windows build, screen by screen and flow by flow, on the runner. Gaps go to FEATURE-GAPS.md. | | queued |

## Beside the W track

| Row | Lane | Scope | Release |
|---|---|---|---|
| B1 browsers | P4 | Browser cards on any Chromium the machine has (Chrome Beta/Dev/Canary, Brave, Arc, Vivaldi, Edge, per-user installs; Windows candidates only under MyGo), and a pinned, sha256-checked chrome-headless-shell downloaded when there is none. | 0.7.5 |
| C1 console | P6 | release.yml builds the React console by default; `vars.COOKREW_CONSOLE_ENGINE=wasm` opts into the wasm one. A React worker that finds a Wasm console cache takes over at once, once (scripts/console-sw.mjs). | 0.7.4 · done in 6b74eedc |
