# Electron vs MyGo: what the native app does not do yet (QA, 2026-12-02)

How this was found: every channel `src/preload/index.ts` exposes (310), checked
for (a) a call from `src/renderer/src` through its `window.cookrew.<method>` and
(b) any route in `native/` (channel string, source method, or console API).
Channels the renderer no longer calls are dead in both and are not listed.
The `[-]` components in PORTING.md were rechecked: ReactFlow is no longer
rendered (`App.tsx` mounts `<Canvas />` only; TerminalNode/NoteNode/LodOverlays/
SnapGuides/CableHarness are imported, never drawn), GrantPanel is retired
(`ServedTeamCard.tsx:13`) — those marks stand.

Shell features still 要做 are in SHELL-PARITY.md and are repeated at the end.

## A. Renderer features with no native route (live in Electron)

| # | Feature (renderer file) | Channels | Lane |
|---|---|---|---|
| A1 | Roster export toggle / team grant state (RosterPanel.tsx, grant-state.ts) | grant:list, grant:export, grant:unexport (+ enrol/restore/revoke behind the retired GrantPanel) | P7 |
| A2 | Who is calling a served team (served-callers-store.ts) | serving:callers (event) | P7 |
| A3 | Card history paging: checkpoints and turns (role-checkpoint.ts) | trace:page, turn:page | P4 |
| A4 | "Latest changed" bus (latest-changed-bus.ts) | trace:latest-watch, trace:latest-changed | P4 |
| A5 | Terminal overlay scroll seed (TerminalOverlay.tsx, live-scroll.ts) | pty:seed | P4 |
| A6 | Browser layer live stream token (BrowserLayer.tsx) | browser:stream-token | P4 |
| A7 | Card menu folder pick (CardMenu.tsx) | dir:pick | P4 (MyGo Dialog.Open exists: wire it) |
| A8 | Cloud sandbox hosts: create / destroy / list (routing/sandbox-hosts.ts) | sandbox:create, sandbox:destroy, sandbox:list | P5 |

## B. Shell (from SHELL-PARITY.md, 要做)

| # | Feature | Lane |
|---|---|---|
| B1 | ⌘W closes the topmost card before the window (app:cmd-w) | P9 — **done** db932aa7: the menu's Close runs Store.CmdW (guest → browser tab → window-card → agent page → item → card → board), the window never closes on ⌘W |
| B2 | Daemon gone → a sheet in the Go view, not only a log line | P9 — **done** b79b9e01: the box's words ("Cookrew stopped" / "Cookrew's background process {reason}. Start Cookrew again.") as a sheet with one way out; a quit of ours shows none |
| B3 | Accessibility status for remote control (isTrustedAccessibilityClient) | P9 — **done** 5b1c8621: asked of the app (AXIsProcessTrusted through cgo), `$shell:grant` · accessibility, cached 5 s in the shim |
| B4 | Touch ID unlock (LocalAuthentication via cgo, promptTouchID over the ask) | P9 — **plan** (below) |
| B5 | `cookrew-machine://` scheme registered by the app | P9 — **done** 5b1c8621: declared in mygo.json (so the bundle's CFBundleURLTypes carries it), registered at launch, and a link of that shape goes into that machine |
| B6 | Browser cards: per-card session / cookie vault story | P9 — **plan** (below); the vault itself seals again now (safeStorage is real) |
| B7 | Encoder / capture-host / settings-guide windows (guide:* channels) | P9 — **plan** (below) |

## Rules for every lane

- Behaviour as Electron's: read the renderer and `src/main` handler, port the
  same flow; a test that drives it (Tester or `TestRealCookrewd*`).
- No GUI on the owner's desktop: sandbox runs hidden (`COOKREW_SHELL_HIDDEN=1`
  or `-sandbox` with the window hidden), never a launch loop, never the owner's
  account or running app.
- Mark each row done here with the commit, or say why it cannot be done.

## P9's plans for B4, B6, B7 (2026-12-02)

### B4 — Touch ID (unlock, and turning remote control on)

Electron's flow is `systemPreferences.promptTouchID(reason)`, drawn by macOS
over the app; `canPromptTouchID` gates whether the password path is offered at
all. Both are the daemon asking for something only the app's identity can
present.

- `native/touchid_darwin_cgo.go` (`//go:build darwin && cgo`): `LAContext` +
  `canEvaluatePolicy:` and `evaluatePolicy:localizedReason:` with
  `kLAPolicyDeviceOwnerAuthenticationWithBiometrics`. The API is asynchronous
  with a reply block; the cgo call parks the ask's goroutine on a channel and
  the block answers it (the ask already runs off the main thread).
- `$shell:touchid` {op: "available"} → yes/no, {op: "prompt", reason} →
  approved/refused/cancelled — the third distinguished, as Electron's error
  codes do (a cancel is not a wrong finger).
- shim: `canPromptTouchID` and `promptTouchID` over the ask, cached like the
  grants; a build without cgo says no, so unlock offers the password (today's
  behaviour).
- Tests: the bridge's two ops with a fake Native; the shim's; and a real one
  that cannot be automated (a person's finger) — `canPromptTouchID` on this
  machine, plus a manual step in QA's script: lock, unlock with Touch ID.
- Not done here because: it needs the AVCapture-protected entitlement story and
  a human finger to prove; the code is small, the verification is not.

### B6 — Browser cards: one session per card, and the vault

What is left after safeStorage (2026-12-02): the vault seals again, so
`card-cookie-vault.ts` restores and saves. The session does not: main used
`session.fromPartition('persist:card-<id>')` and `webRequest` guards, and that
session belongs to the app that draws the page — the Go app, whose cards use
MyGo's `WebView` with `Session` and `Cookies`.

- The Go app owns the live session (MyGo `Session`, `Cookies.Set/List` per
  card), and the *vault* stays where it is (a file per card, sealed by the
  daemon's sealer) so an account's card keeps its cookies across restarts.
- One ask, `$shell:cookies` {op: "load" | "save", card, cookies} over the owner
  link: the app hands the daemon what the page has, and asks for what it had.
  No new format: `card-cookie-vault.ts`'s file and its sealing are reused.
- The `webRequest` guard (Magpie's cookie scoping) is the app's own: it is
  MyGo's `WebView` session hooks, not a daemon concern.
- Tests: vault round trip through the ask (a card's cookies saved, a new session
  loaded from them), the guard's host scoping, and no cookie of one card
  visible to another.
- Not done here because: it moves a feature the Go browser cards already
  half-own; it wants the card layer (P2/P4) to say where a card's session
  lives, not guessed from here.

### B7 — The three windows a daemon cannot open

`cast-encoder-window.ts` (a hidden window that encodes H.264 for remote
desktop), `capture-host.ts` (a hidden window for cameras), and
`settings-guide-window.ts` (the page that shows where to grant Screen
Recording / Accessibility / notifications, `guide:open`).

- **Settings guide (cheap, first slice)**: the guide is UI, and the Go app
  already has one (`app/devices_guide.go`) for the device checks. What is
  missing is the *system* pane: `shell.openExternal` with
  `x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture`
  (and `…?Privacy_Accessibility`) — the daemon already offers
  `openScreenRecordingSettings`, so this is wiring the Go row to it, plus the
  same for Accessibility. Worth doing with B3: a denied grant needs a door.
- **Camera (capture-host)**: `use` streams a camera as a card. The app can
  capture with AVFoundation (cgo) and hand frames over the ask like the screen
  frames (the cast path already takes JPEGs), or MyGo's media APIs if they
  cover devices. The daemon keeps its per-camera state and its frames.
- **Encoder**: the hardest. The daemon cannot create the offscreen window that
  encodes H.264, and the Go side has no encoder. Two ways: (a) keep sending
  JPEG frames (what a cast already takes, and what P9's screen capture answers
  with) and let the phone's decoder take the bitrate — simplest, more
  bandwidth; (b) move the encoder into the app: VideoToolbox through cgo
  (`VTCompressionSession`), fed by the same screen frames, answering H.264
  samples over the ask. (b) is a week of its own and must be measured against
  the phone's side of `cast-video-out.ts`.
- Not done here because: the guide is small but the other two are projects, and
  the owner asked for plans on this row.

## D. 交互（owner 21:59）

| # | 现象 | 根因 | SHA |
|---|---|---|---|
| D1 | 远程控制的授权走不通：点「Allow」后系统设置会开，但 Cookrew 在**辅助功能**列表里根本没有一行，开关无处可点；屏幕录制那行点完也没有出现系统自己的询问 | ① Electron 的 `openAccessibilitySettings` 调的是 `isTrustedAccessibilityClient(true)`——**带 prompt 的那次调用才会弹系统询问并把 app 加进列表**；shim 忽略了参数、只读状态，于是面板让 owner 去开一个 Settings 里不存在的 app。② `settingsName` 来自 `readMacListedApp()`（读进程的 bundle），daemon 的进程是 bundle 里的 Electron 运行时，实测报出 **“Alma”**（启动它的 app），于是面板让人去开一个不存在的 app，且 `packaged` 也据此错了（restart 说 by-hand） | bd7f6fed |
| D2 | 授权后状态不刷新 | 面板本来就有「Check again」（每次操作后也会 `readRemote()` 重读），链路在；真正被 D1 挡住的是「先能授权」。shim 的 grant 缓存 5 s，重读即可拿到新状态 | bd7f6fed（无改动，核对） |
| D3 | 远端请求控制时「本机的同意弹窗」 | Electron 的远程台**没有**按请求弹窗：本机的同意就是「Allow remote desktop」开关 + 它自己的 unlock sheet（远程解锁要 Mac 的密码/救援码），Go 侧同样已有。不是缺失，是设计如此 | — |

Real-device evidence (one `-sandbox` instance, windowed, own data dir and port; the owner's app untouched): 0.7.1 daemon answered `use:screen-settings("accessibility")` with `{ok:true}` in 0.1 s (the pane opens) while `use:remote-access` said `control.accessibility:false` and `build.settingsName:"Alma"` — the two roots above. After the fix the same button first raises macOS's own question (`AXIsProcessTrustedWithOptions`, so the app joins the Accessibility list) and the rows name Cookrew.

Not automatable here: the final switch in System Settings is a person's click; the QA step is — open the remote rows, press Allow on Accessibility (macOS asks; the app appears in the list), switch it on, return, press Check again; `control.accessibility` goes true.

