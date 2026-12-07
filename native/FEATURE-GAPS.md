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
| A1 | Roster export toggle / team grant state (RosterPanel.tsx, grant-state.ts) | grant:list, grant:export, grant:unexport (+ enrol/restore/revoke behind the retired GrantPanel) | P7 — **not a gap: dead in Electron too.** AgentRow retired the toggle (owner ruling 2026-08-26): it takes exportState/onExport/onUnexport and never draws or calls them, so grant:export/unexport are unreachable; grant:list is a side-effect-free read whose roster feeds only that retired prop. Not ported (a read nobody sees). Tripwire: tests/native-gaps-dead-paths.test.ts fails if the toggle returns — 05909465 |
| A2 | Who is calling a served team (served-callers-store.ts) | serving:callers (event) | P7 — **not a gap: dead in Electron too.** Only CardCallerAvatars subscribes, only TerminalNode mounts it, and App.tsx declares nodeTypes without passing them to any ReactFlow (it mounts `<Canvas />` alone), so the subscription never opens. Not ported. Same tripwire (whole-renderer import scan) — 05909465 |
| A3 | Card history paging: checkpoints and turns (role-checkpoint.ts) | trace:page, turn:page | P4 · **no gap**: the only caller is saveRoleFromCheckpoint's numeric branch, and nothing reaches it — CardMenu passes the TurnRecord it read with turn:history, and SaveRoleInline (the numeric caller) is retired and rendered nowhere (2026-11-03). Native does the live flow (card_menu.go: ListTurns → the picked record → role:save), held by TestCardMenuFlow. |
| A4 | "Latest changed" bus (latest-changed-bus.ts) | trace:latest-watch, trace:latest-changed | P4 · **done 883612d3**: Owner.FollowTail watches, reads on each trace:latest-changed for its id, 10 s backstop, unwatches (TestFollowTailRidesTheLatestPush / WithoutTheWatch; TestRealCookrewd takes and lets go the watch). |
| A5 | Terminal overlay scroll seed (TerminalOverlay.tsx, live-scroll.ts) | pty:seed | P4 · **done 1eb71603**: source.Seeds (Owner pty:seed, Remote /seed), live-scroll.ts's policy on liveTerm, MyGo terminal OnScroll (TestP4LiveView*, TestP4GhosttyKeepsTheSeed on libghostty-vt; TestRealCookrewd asks pty:seed). Short of the renderer: while the pane's program takes the mouse MyGo gives it the wheel (OnScroll not asked), and a wheel held for the seed is not replayed (no ScrollBy in MyGo's terminal API). |
| A6 | Browser layer live stream token (BrowserLayer.tsx) | browser:stream-token | P4 · **not ported, by design**: the token only authorizes the WebSocket fallback (127.0.0.1:8639, ?desktopToken=) that useBrowserStream dials when the port goes unanswered — "a desktop without the port (an older preload)". Native streams over that port (OpenCast → browser-stream:open → owner-ports), the path that needs no token, and app and daemon ship in one bundle, so the older-preload case cannot arise. Porting it would add a WebSocket client to go.mod and the companion port to the app for no reachable case. Related, open: native has no first-frame deadline (FIRST_FRAME_TIMEOUT_MS 4 s) or redial when a cast line fails (app/cast.go) — its own row if wanted. |
| A7 | Card menu folder pick (CardMenu.tsx) | dir:pick | P4 · **done 127bebcc** (already wired: main.go's PickWorkspaceFolder = Dialog.Open{Directory}, card_menu.go's Browse… → terminal:set-cwd; the audit matched the channel string only). TestP4CardMenuBrowse drives pick / cancel / picker error / no picker. |
| A8 | Cloud sandbox hosts: create / destroy / list (routing/sandbox-hosts.ts) | sandbox:create, sandbox:destroy, sandbox:list | P5 — flow done `743b04b5`; host + UI open (below) |

### A8 in detail (P5, 2026-12-02)

- **Done (`743b04b5`)**: the renderer's module itself — `readSandboxHosts` (this computer over
  `sandbox:list`, every other online machine over `callMachine GET api/sandboxes`, 404/nothing is
  no host, 502 is a host that could not list), `createOn` (201 elsewhere), `destroyOn` (200
  elsewhere), its copy and `parseSandboxRows` — ported to `app/p5_sandbox_hosts.go` with
  `core/source/sandbox_hosts.go` (the three channels on the owner link) and the bridge in
  `app/p5_sandbox_hosts_bridge.go`. Held by `TestP5SandboxHostsMatchesRenderer` (1200 cases
  against the module through `teams.mjs`) and `TestP5SandboxHostsFlow` (a fake desktop: hosts here
  and on another machine, create and destroy on both, 404 / 502 / null).
- **Not done, and not this flow's**: `src/main/sandbox-host/` — the host service behind those three
  channels (E2B Embed sessions from `~/.e2b-embed/env.sh`, its ledger, `api/sandboxes` routes,
  `vm-boot`). The MyGo app answers nothing for them, so a read comes back as "this computer makes
  none" and a machine that never answers is not shown: the flow degrades as the module does, it
  does not lie. Porting the host is its own piece of work (an HTTP client to E2B plus a ledger and
  a boot script), and cannot be exercised here without the owner's E2B credentials.
- **No UI to drive**: nothing in `src/renderer/src` imports `routing/sandbox-hosts.ts` any more —
  only `tests/sandbox-hosts.test.ts` does — since the devices view moved to the canvas. So there is
  no screen to compare, and no Tester test that could show one; a panel that draws it is a
  component's to add, and this flow is what it would call.

## B. Shell (from SHELL-PARITY.md, 要做)

| # | Feature | Lane |
|---|---|---|
| B1 | ⌘W closes the topmost card before the window (app:cmd-w) | P9 — **done** db932aa7: the menu's Close runs Store.CmdW (guest → browser tab → window-card → agent page → item → card → board), the window never closes on ⌘W |
| B2 | Daemon gone → a sheet in the Go view, not only a log line | P9 — **done** b79b9e01: the box's words ("Cookrew stopped" / "Cookrew's background process {reason}. Start Cookrew again.") as a sheet with one way out; a quit of ours shows none · P10 — a daemon that dies also leaves a crash report (crash_sheet.go), and that is asked first: the stopped sheet waits for it (merge 0f36b0e7 · TestTheDaemonsReportComesBeforeCookrewStopped) |
| B3 | Accessibility status for remote control (isTrustedAccessibilityClient) | P9 — **done** 5b1c8621: asked of the app (AXIsProcessTrusted through cgo), `$shell:grant` · accessibility, cached 5 s in the shim |
| B4 | Touch ID unlock (LocalAuthentication via cgo, promptTouchID over the ask) | **done** 2026-12-04: `touchid_darwin_cgo.go` (LAContext, biometrics; the sheet is taken back after 90 s), `$shell:touchid` {available, prompt}, the shim's `canPromptTouchID` (5 s cache, warmed at connect) and `promptTouchID` (rejects on cancel/wrong finger/no sensor). The lock's USE TOUCH ID, the account's switch and remote control's confirmation all ask the app now. Also: entry.ts forwards an ask's timeout, so a dialog waits 10 min for a person, not the link's 10 s |
| B5 | `cookrew-machine://` scheme registered by the app | P9 — **done** 5b1c8621: declared in mygo.json (so the bundle's CFBundleURLTypes carries it), registered at launch, and a link of that shape goes into that machine |
| B6 | Browser cards: per-card session / cookie vault story | P9 — **plan** (below); the vault itself seals again now (safeStorage is real) |
| B7 | Encoder / capture-host / settings-guide windows (guide:* channels) | P9 — **plan** (below) |
| B8 | The sandbox host service behind `sandbox:list/create/destroy` (src/main/sandbox-host: E2B sessions, ledger, api/sandboxes, vm-boot) | unassigned — A8's flow is ported and waits on it |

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

Started 2026-12-07 (owner's option A, step 1, `app/native_page.go`): a card of
this machine shows in MyGo's `WebView` on the desktop, one persistent
`Session` per card ("cookrew-card-<id>"). Its cookies come from the card's
running Chrome (else the vault) over `browser:native-cookies`, and the ones the
web view changes go back over `browser:native-cookies-save`
(`src/main/native-card-cookies.ts`). Agents still act on Chrome. Still open from
this section: the `webRequest` guard in the web view's session, and the write
path (NSEvent, WebView2 CDP, GdkEvent).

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

## C. Behaviour QA, flow by flow (P1, 2026-12-02)

Read against the renderer's window-wide listeners and `src/main` handlers, each
fixed one driven by a Tester or a real cookrewd.

| # | Flow | Electron | MyGo before | Lane | Done |
|---|---|---|---|---|---|
| C1 | Full view: ⌥] / ⌥[ page the deck (StageView.tsx) | yes, not while a field takes text | arrows and drag only | P1 | 5a79946f · TestP1DeckKeys |
| C2 | Card quick reply: ⌘V a picture / drop files (quick-reply.tsx · usePromptAttach) | into the agent's draft | text only | P1 | 767b74f1 · TestP1CardReplyTakesFiles |
| C3 | Folded prompt: Enter opens it, a pasted picture opens it attached (enter-opens.ts) | yes | face click only (its tip says "press ⏎") | P1 | ede0396d · TestP1FoldedPromptOpens |
| C4 | Agent life on a real daemon: board → card → full → type in its shell → note + browser wired → × removes, shell ends | yes | untested end to end | P1 | 6c1cc142 · TestRealCookrewdAgentLifecycle |
| C5 | Notifications main takes back on focus leave Notification Center (notifier.ts · clear) | yes | CloseNotification was empty | P1 | 8968e205 · TestP1ShownNotesClose |
| C6 | A make's event toasts (.spawn-toasts, top 60 right 16) cover the full view's tool corner until they clear | same in both | same | — | logged, not a gap |
| C7 | The box's draft IS the agent's input line (live-line.ts, owner 2026-12-04: a send from the box stayed in LIVE unsent, CHAT/LOG never saw it): words typed onto the line as written, a send is what is left + an Enter of its own (Codex: box rebuilt), LIVE's words come back into the box | yes | the whole draft in one burst with its Enter behind it on send; LIVE's words never came back | — | live_line.go · TestTheBoxTypesItsWordsOnTheLineAndSendsOnlyEnter, TestWordsTypedInLiveComeIntoTheBox |

Checked and the same in both: notifications and their click, tray rows, focus/blur to
the notifier, dialogs, ⌘V into a terminal, files dropped on a terminal, "/" opens the
board, the wall's keys. Push-to-talk (hold ⌘ 350 ms, ptt-machine.ts) and the zoom's
wheel crossing between agents and artifacts (ZoomView.tsx · crossSide) are not ported:
P2/P6 to take.

## D. 交互（owner 21:59）— real-device QA

One `-sandbox` of /Applications/Cookrew.app 0.7.1 (MyGo), its own data and port,
real clicks and typing through computer-use on its pid; the Electron 0.6.111 copy
the same way. Shots: /tmp/p1-rq/shots (MyGo), /tmp/p1-rq/eshots (Electron).

Rows are named by the lane that wrote them (D-P1-1, D-P9-2…): P1, P6 and P9 each
began at "D1" on 12-02, and the merge (22:50) renamed them.

| # | 现象 | 根因 / 修复 | 归属 | SHA |
|---|---|---|---|---|
| D-P1-1 | New workspace: typed "QA ws" with Pinyin (SCIM.ITABC) on, pressed CREATE → saved as **"QA w s"** (the IME's preedit, with its syllable spaces, committed as text). mygo-08-typed.png shows the underlined "w s" in the field | the field commits the marked text verbatim when a press takes the focus; Electron comparison pending — **fixed by P5 (D-P5-1)**: the preedit is given up when the focus leaves. | P5 | 00217c81 |
| D-P1-2 | A press right after another press that changed the view is lost: WORKSPACES in the dock after ARTIFACTS (mygo-12/13), the account "?" after closing ⋯ by a press outside (mygo-16); the same press again works (mygo-20, 22) | the known "click does not trigger" (P9 7019caf3 family), seen on the real window — see D-P5-2 for the reproduced layout bug and the remaining desktop input-delivery gap. | P5 | e0ba715c |
| D-P1-3 | First run: the stage's buttons (New workspace, the workspace doors, dock) are in the accessibility tree under the check page | **Closed (12-03): no press reaches them.** The page is a scroll the size of the stage built over it (`firstRunView` · ZIndex 50), as `.fr-stage` (absolute, inset 0, z-index 46) is over the zoom's controls (z-index 44) in first-run.css. `TestP1FirstRunCoversTheStage` (Tester), on the check, the first task and the wait: of the 25 controls read off the stage itself (Look around first), the 13 still in the tree are none the input target at their centre (Tester.Click's hit rule, which sends nothing when it errs); a real press in each control's place where the page holds nothing of its own (13/25 at the check, 25/25 at the task and the wait) changes nothing of the stage (stop, workspace, sheets, each tile's deck, card and last observed press); a sideways drag and wheel over the deck turn nothing; Tab never stops on a stage control (none takes the focus). With the stage shown the same wheel, drag and press each change it; with the page made see-through (`IgnoreInput` on its scroll) the test fails at the first control. The dock is not built while the page is up. The controls staying in the tree is TS's behaviour too (the scene stays in the DOM under .fr-stage; only .zv-controls and .cr-dock are `visibility: hidden`, at the check), so an assistive client can still press them in both; `IgnoreInput(true).AccessHidden(true)` on the stage would make it inert, if that is wanted beyond TS. No code change | P1 | 26290d0a |
| D-P1-4 | ⋯ menu opens and a press outside closes it; New workspace sheet opens/creates; dock stops devices/artifacts/agents; account sheet | same as Electron (to confirm on Electron) | — | — |
| D-P1-5 | First run's task page (found reading TS against Go, 12-03): TS has deliberately no field there — the app's own prompt box at the foot is held open (FirstScreen.tsx's header; first-run.css hides only its tray and tools under `body.cr-first-task`), an example lands in its draft, and Enter starts the agent the way every agent starts, "so the person also learns where they will type from now on". MyGo draws its own "First task" box and a Start button inside the page, and builds no dock while the page is up | open: a port gap in `firstrun_view.go · firstScreen` and `stage()` (the dock comes after the page's early return). Not a press problem (D-P1-3). No reference of the task page exists (only `p5-preflight.png`), so no parity test saw it | P1 | — |
| D-P5-1 | D-P1-1 fixed: a press while Pinyin still shows marked text no longer commits it | MyGo's `ui/text_input_client.go · textInputAdapter.release` calls the field's UnmarkText when the focus leaves, which keeps the marked text as typed; the darwin surface's discardMarkedText arrives at a field that no longer has the focus. In our layer: `app/p5_ime.go · imeKeep` puts the committed value back when the composition goes with the focus; every text input is made through the ime* constructors (TestEveryTextInputIsMadeThroughTheIMEWrappers holds it — the crash sheet's note slipped in beside it and was moved over at the merge). Upstream: release should cancel (SetMarkedText("") then UnmarkText). The terminal already drops its preedit. Tester verifies that Enter stays with the IME, CREATE discards the unconfirmed text, and a committed Chinese candidate survives focus loss. Real SCIM retest and Electron comparison are pending. | P5 | 00217c81 · 538667bb · 66a6e319 |
| D-P5-2 | Dock clicks across a stage change, and first click after an overlay closes (D-P1-2) | `Context.Key` pins the window content and both dock layouts so siblings can come and go without reassigning their descendants' press IDs. `TestP5PressSurvivesAStageChange` fails without the desktop dock key and passes with it. In the instrumented desktop trial, two missed automation clicks never reached the AppKit local event monitor, so the reported desktop sequences still need verification with the final patch. | P5 | e0ba715c |
| D-P6-1 | 工作区墙 tile 上的 artifacts 点不动：点扇面直接跳 ARTIFACTS 停点，扇面不展开、不能翻、点不开具体那一页；pocket 永远 1/N（0.7.1 真机复现，`/tmp/p6-tileqa/repro-*.png`） | 不是被别的命中区盖住（Tester 点 fan/pocket 都落在 `door-items`）：Go 的 `stop_workspaces.go · tile` 把整个 folder 做成**一扇门** `openArtifacts`，WorkspaceTile.tsx 的扇面状态（useSwipe、showFan/peeking、closeSoon 1s、pocket 的 front、faceTapOpensAgent）一样都没移植<br>**修复**: `29bd36ad`：`p6_tile_fan.go` 每张 tile 自己的状态；第一下打开扇面（升到整张 tile）、横拖/甩/横向滚轮翻页、再点开当前页（`openItem`）、鼠标离开 1s 收起；pocket → 该页所在的 artifacts（n/N）；头像第一下在 tile 里出 agent 卡、第二下进 agent；T3 的 >8px / ≥400ms 不算点击、悬停不展开。`p6_tile_fan_test.go` 5 条 Tester 真实点击路径（变异验证：去掉 8px/400ms/扇面状态都会挂）。真机修后 `/tmp/p6-tileqa/fixed-*.png`<br>**跟进 `01f66ed5`（12-03）**：12-02 真机那次「拖完再点开错页（前面 QA note 3，开了 QA note 2）」用 Tester 定点复现**没复现**，排查过的路径：① Go 没有 settle 动画也没有惯性回调——index 只在松手那一帧（`p6FanDrag` 的 release，甩动 +0.5 页）和横向滚轮改，之后没有任何计时器再改；点击读 `t.index`，画在最前的页也由 `t.pos`=index 定，两者同源（与 useSwipe 的 `go()` 松手即设 index、click 读 `items[index]` 一致）；② `TestTileFlingThenPressOpensTheSheetDrawnInFront`：甩动（每步一帧 / 中间无帧 / 长甩 / 连甩两次不等帧 / 来回）、滚轮、以及按住位置时 deck 变化（新 note 插到最前）——每种都在下一帧立即点，断言打开的 = 屏上标为 "In front: …" 的那页，全过；变异（点击读 index+1）会挂。③ 唯一能让「看到的」和「打开的」分开的是 deck 在截图与点击之间变了序（index 按位置不按 id，TS 同样），已写进测试作为一致性守卫，未改行为。顺带修两个真 bug（修前挂、修后过）：**横向滚轮翻页从来没生效**（挂在 ObserveInput 上，它只看按下/抬起不看滚动 → 改 fan 的 HandleInput，只吃横向）；**收起计时用墙钟**而 `c.After` 用窗口时钟，机器卡顿 >1s 时扇面在点击落地前被收起（宽跑负载下 3 条 tile 测试偶挂的原因）→ 全部改 `c.Now()`（`TestTileFanLingersOnTheWindowsClock`）。 | P6 | 29bd36ad, 01f66ed5 |
| D-P6-2 | T3 的 12px 死区环与 44px 下限 | workspace-card-demo 是 11-28 的 430×404 旧 tile；11-29 TS 改成 260 绘制、名字条 30、pocket 34 —— 44px 和死区环与现行 TS 几何冲突<br>**修复**: 未做，等 owner 定：要改就先改 TS 的 workspace-tile.css，再跟 | owner (to decide) | — |
| D-P9-1 | 远程控制的授权走不通：点「Allow」后系统设置会开，但 Cookrew 在**辅助功能**列表里根本没有一行，开关无处可点；屏幕录制那行点完也没有出现系统自己的询问 | ① Electron 的 `openAccessibilitySettings` 调的是 `isTrustedAccessibilityClient(true)`——**带 prompt 的那次调用才会弹系统询问并把 app 加进列表**；shim 忽略了参数、只读状态，于是面板让 owner 去开一个 Settings 里不存在的 app。② `settingsName` 来自 `readMacListedApp()`（读进程的 bundle），daemon 的进程是 bundle 里的 Electron 运行时，实测报出 **“Alma”**（启动它的 app），于是面板让人去开一个不存在的 app，且 `packaged` 也据此错了（restart 说 by-hand） | P9 | bd7f6fed |
| D-P9-2 | 授权后状态不刷新 | 面板本来就有「Check again」（每次操作后也会 `readRemote()` 重读），链路在；真正被 D-P9-1 挡住的是「先能授权」。shim 的 grant 缓存 5 s，重读即可拿到新状态 | P9 | bd7f6fed（无改动，核对） |
| D-P9-3 | 远端请求控制时「本机的同意弹窗」 | Electron 的远程台**没有**按请求弹窗：本机的同意就是「Allow remote desktop」开关 + 它自己的 unlock sheet（远程解锁要 Mac 的密码/救援码），Go 侧同样已有。不是缺失，是设计如此 | P9 | — |
| ~~D-P9-4~~ | ~~隔离的 cookrewd 会去抢 owner 的 Magpie 转发端口：P2 的 e2e 日志里，测试 daemon 想绑 127.0.0.1:3428，只是因为 owner 的 daemon 占着才 EADDRINUSE；owner 的 daemon 没开时，测试 daemon 就会把这个端口抢走，Magpie 的 provider 随后会把请求发到测试 daemon~~ | ~~`magpie-remote/setup.ts · ensureForwarder` 不管开关都占 `MAGPIE_FORWARD_PORTS[0]`，而 `daemon.Isolated` 隔离了手机端口，却没隔离这个端口~~ | P2（协调线 12:33 转交，P9 划掉） | 见 P2 的行 |
| D-P2-1 | browser 卡 full view 不能用：打开卡片一直「LOADING LIVE BROWSER VIEW」，或页面缩在卡片尺寸 720×560 里 letterbox、点了没反应；切到另一个标签画面仍是上一个标签的页；Mac 换掉页面后断线就再也不回来（`/tmp/p2-browser-evidence/before-loading.jpg`、`before-tab-switch-stale.jpg`、`before-fullscreen-letterbox.jpg`） | 四处，都在 `app/cast.go`/`browser_layer.go`：① 开线时 offer 的视口在冷启动的 Chrome 挂上 viewer 之前就被 daemon 丢掉（cast-viewer.ts · 无 instance 直接 return），页面留在卡片尺寸、输入绑在一个从未画出的 revision 上 → 收到 `ready` 后再 offer 一次；② 一张卡只开一条流，而 daemon 的线绑在开线时在前台的那个标签 → 照 BrowserTabView 按标签开流（`castFor(card, tab)`），切标签的 node:update 落地后再拨一次；③ 线断了不重拨 → 按 useBrowserStream 的 reconnectDelayMs（1 s 翻倍，≤10 s）重拨并保留上一帧；④ AppKit 会把触控板的点按标成 touch 子类型，cast 把它当手指、等一个 macOS 永远不发的触点 → 桌面（非粗指针）上走鼠标路径。真机修后：页面铺满卡片并实时（`/tmp/p2-browser-evidence/after-live-fills.jpg`）。测试：`TestP2BrowserFullViewWorks`（Tester 真实点击：冷启动丢 offer、按标签的页、Mac 断线重拨、全屏+Esc、返回；旧代码在「页面达到视图尺寸」处挂）、`TestP2BrowserFullViewAgainstRealCookrewd`（真 cookrewd + headless Chrome：点击/输入/滚轮由**页面自己的** document.title 回执确认，全屏实时、Esc 回到卡片仍实时）；⌘W 由 P9 的 CmdW 负责（多标签先关当前标签）。前进/后退：Electron 0.6.111 的全屏视图没有这个控件也没有快捷键，未加。 | P2 | ff89a30b · d6da99de |
| D-P2-2 | 冷启动后卡片的标签地址被写成 `about:blank`（Chrome 里的页面其实是对的），重启后卡片显示 blank | daemon 侧：`headless-chrome.ts · connectPage` 在 Chrome 提交首个导航前就 `refreshPageState`，读到 `location.href = about:blank` 经 onPageState 回写进卡片。src/main 的竞态，Electron 0.6.111 同一段代码。修：每页 `committed`，首个真实导航提交前看到的 about:blank（location.href / targetInfoChanged）不回写，保留卡片地址；提交后真去 about:blank 照报 | P9 | 401bbd17 |
| D-C-1 | Full screen from an agent's page (owner, 23:39 on 0.7.1): the browser card open under Mygo Refactor's transcript said "Full screen" and nothing came over the window; Esc did nothing — stuck until the page closed | `browserFullView` drew only for the card's own sheet (`s.item`); from the attach panel (AttachPanel.tsx · BrowserSlot) the chrome went full, the panel drew its placeholder, and the Esc that ends it lives in the overlay that never drew. BrowserLayer.tsx's embedded 'full' is either host's: the place showing the card now claims the overlay each frame (`browserChrome.host`), and a full screen no place shows any more ends. TestP2FullScreenFromAnAgentsPage (fails on the old code) | 协调线 | b2b2b1fe |
| D-P2-3 | D-C-1 真机复核（QA 副本 = 主线 db363959，单 sandbox，Checker 的 agent 页挂着两标签的浏览器卡）：Full screen 盖满窗口、页面实时，真鼠标点击到达页面（页面自己的 title→`click`、焦点进 input）—— 好；但全屏时按 **⌘W**（菜单 Close）把**整个 agent 页**关了，卡片两个标签都还在（`/tmp/p2-browser-evidence/agent-fullscreen-live.png`、`agent-cmdw-closed-the-agent-page.png`） | `app/cmd_w.go · CmdW` 只用 `s.item` 找全屏的卡，agent 页挂的卡全屏时 `s.item` 是 ""，于是落到「关 agent 页」。App.tsx · cmdWRef 是：被放大的浏览器多标签就关当前标签，不管挂在哪。修：用全屏卡自己的 id（`s.browser.id`，没有时退回 `s.item`）；只剩一个标签时结束全屏、agent 页保留。TestP2CmdWInFullScreenFromAnAgentsPage（旧代码挂在「关掉前面的标签」）。修后真机复核没做成：00:2x 起屏幕锁着（CGSSessionScreenIsLocked=1），computer-use 和直发的事件都进不了窗口。Esc/键入/滚轮在真机上同样送不进后台窗口（AppKit 不给非 key 窗口 keyDown，发给 pid 的滚轮也没到），由 TestP2FullScreenFromAnAgentsPage（Esc）与 TestP2BrowserFullViewAgainstRealCookrewd（真 Chrome 回执：键入、滚轮）覆盖 | P2 | 44398b4a |
| D-C-2 | Every `cookrew` command answered `Cannot reach the Cookrew app (ENOENT)` under the MyGo app (0.7.1 on 12-02 21:02, 0.7.2 on 12-03 05:24): `~/.cookrew/socket` named `$TMPDIR/cookrew-runtime/cookrew.sock`, and nothing was there — agents in panes (`COOKREW_SOCKET`) as much as a shell | Not the restart race first suspected: three clean restarts (old daemon gone, path empty) all ended the same. The daemon's stderr (`open --stderr`): "CLI socket left alone …: it could not be probed (timeout)". The heavy boot starts the claim late in a loop turn and holds the loop past the probe's 500 ms; that turn's timers run before the next turn's I/O, so the timeout beat the waiting ENOENT. Fix: nothing at the path needs no probe; a fired timer gives the waiting answer one more turn. `tests/socket-claim.test.ts` reproduces it (claim from setImmediate, loop held past the timeout: absent / stale / live red before, green after); `cli_socket_e2e_test.go` holds the contract on a real isolated cookrewd | 协调线 | 35d61e86 |
| D-P10-1 | Crash reports carry no prompt, output or raw runtime text | Daemon: the error message is kept (redacted, shown whole in View report before sending) except a SyntaxError's, which becomes "message omitted (a SyntaxError can quote its input)" — JSON.parse quotes its input (regression test fails on the old code). Go: no debug.SetCrashOutput (it wrote unredacted text to disk); main's recover attaches a redacted goroutine dump, a worker panic is an unclean exit. Daemon log tail keeps only fixed diagnostics. Usage counted while off never leaves, even if switched on the same day. | P10 | 5aec8816 |
| D-P2-4 | 30 headless Chromes left at ppid 1 by the real-cookrewd e2e runs (27 `p2-full`: TestP2BrowserFullViewAgainstRealCookrewd; 3 `p2-cast`: TestP2DesktopCastAgainstRealCookrewd, a P2 test run 12-02 22:11–22:50 and never committed), 210 processes, 2.46 GB, the oldest 12 h (协调线 10:25). The same for **every quit of the MyGo app**: its cards' Chrome stayed up until the next launch reaped it | cookrewd's stdin is the leash the app holds; the MyGo app quits it by dropping it (`Daemon.Stop`), a crashed app drops it too. `entry.ts` answered with a bare `process.exit(0)`, skipping the quit's drain — the one place a card's Chrome is closed (`index.ts · before-quit → browserManager.shutdown`), and where store/events/panes are flushed; Chrome is the daemon's own child (cr-disclaim execs in place) and went on under launchd. The Electron shell stops the daemon with SIGTERM, which did run the drain. Fix: `daemon/leash.ts` — a dropped leash runs `app.quit()` and exits after 15 s at most; `headless-chrome.ts · trackChrome` SIGKILLs any Chrome not seen to exit on the way out (the floor). TestRealCookrewdClosesChromeWhenTheLeashDrops: old code exited 12 ms after the drop with 10 Chrome processes left; fixed, exit in 0.2–0.3 s, none left, profile exit_type Normal (closed, not killed). TestP2BrowserFullViewAgainstRealCookrewd checks the same after cookrewd exits (failed before: 10 left). **Then the helpers** (full gate 11:15, load ~100): the drain closed the browser (Browser.close ran out its 8 s, the SIGTERM after it ended it) but its network service helper outlived it by more than 5 s at ppid 1. Fix: Chrome is spawned detached and leads its own process group (cr-disclaim only adds POSIX_SPAWN_SETEXEC, which keeps pid/group/session; its helpers join the group, measured); when a browser exits the rest of its group is SIGKILLed at once, and the floor kills a live Chrome's whole group. The e2e asserts the group and gives helpers a bounded 10 s after the browser's 5 s; -race -count=5 at load 34–36: 0 left, authd loginKC 0 | P2 | 2eff1b71 · 42dfb25f |
| D-P2-5 | **Every real-Chrome e2e run (and a -sandbox QA copy with the engine on) put macOS's "Keychain Not Found" dialog (Cancel / Reset To Defaults) on the logged-in desk**: authd `system.keychain.create.loginkc` → SecurityAgent, once per card's Chrome — measured 12-03 10:35 (another lane's gate) and on each P2 run 10:48–11:03 (~25, each up until that Chrome closed or was killed, 2–20 s). Never press Reset To Defaults | an isolated daemon's HOME is not the account's, so Chrome finds no login keychain for its cookie key ("Chrome Safe Storage") and asks macOS to create one; its cookie store hangs on the answer (`Storage.getCookies` unanswered, the close at quit ran out its 3 s/10 s bounds). Fix: `headless-chrome.ts · keychainOutOfReach` — where HOME is not the account's own, Chrome gets `--use-mock-keychain`; the account's own HOME (the app in use) keeps the real keychain and its cards' cookie key. The e2e asserts the flag; after the fix no `loginKC` request in authd's log during the runs | P2 | 2eff1b71 |

QA hazard (not an app gap): the Electron copy run from `~/.cookrew/staged/0.7.1/previous.app`
downloads 0.7.1 and arms Squirrel's ShipIt (`~/Library/Caches/dev.cookrew.app.ShipIt`,
shared by bundle id) to replace **previous.app** on exit. Disarmed at 22:12
(launchctl remove + state moved to /tmp/p1-rq/shipit-removed; previous.app still
0.6.111). Hit again 23:03 by P2 (launched before reading this): ShipIt replaced previous.app
with 0.7.1 although the Electron process was SIGKILLed; restored from the v0.6.111 release
zip (sha512 = its latest-mac.yml, `codesign --verify --deep --strict` ok). Second hazard, worse: Electron with a sandbox `HOME` has no login keychain, so its
first safeStorage write (SecItemAdd) asks macOS, which shows **"Keychain Not Found"
(Cancel / Reset To Defaults) on the owner's desktop** and blocks main (no window:
the ad-hoc clone at 22:12 and the repo build at 22:20 both hung there; sampled).
One such dialog was left up; computer-use may not touch SecurityAgent, so the owner
dismisses it with **Cancel** (never Reset To Defaults). Until a keychain-safe way is
agreed (e.g. a throwaway keychain made the default only for that process, or the
owner's go-ahead to use the real HOME), the Electron side of D is compared by
reading the renderer and src/main, not by running it; D-P1-1's Electron side stays "to verify".

D-P9-1 — Real-device evidence (one `-sandbox` instance, windowed, own data dir and port; the owner's app untouched): 0.7.1 daemon answered `use:screen-settings("accessibility")` with `{ok:true}` in 0.1 s (the pane opens) while `use:remote-access` said `control.accessibility:false` and `build.settingsName:"Alma"` — the two roots above. After the fix the same button first raises macOS's own question (`AXIsProcessTrustedWithOptions`, so the app joins the Accessibility list) and the rows name Cookrew.

Not automatable here: the final switch in System Settings is a person's click; the QA step is — open the remote rows, press Allow on Accessibility (macOS asks; the app appears in the list), switch it on, return, press Check again; `control.accessibility` goes true.

## Rules for every lane

- Behaviour as Electron's: read the renderer and `src/main` handler, port the
  same flow; a test that drives it (Tester or `TestRealCookrewd*`).
- On the owner's Mac: one `-sandbox` instance at a time, its own data and port; its window
  may show for real-device QA (owner, 21:59). Never a launch loop (21:20: a timing loop kept
  relaunching windows), never the owner's account or running app. Electron comparisons: not
  from `~/.cookrew/staged/*/previous.app` (ShipIt replaces it on exit) and not with a swapped
  `HOME` (macOS's "Keychain Not Found" lands on the owner's desktop) — see D.
- A row is named by the lane that writes it: D-P5-2, not D2.
- Mark each row done here with the commit, or say why it cannot be done.

## W. Windows (0.8.0)

| Id | What | State |
|---|---|---|
| W-P1 | Windows paths in the prompt box: a dropped file goes in escaped as Terminal.app escapes (`C:\Users\…` with every `\` doubled, spaces as `\ `), a picture at a `C:\` path is not drawn as a picture (picture tokens start with `/`), and macOS's TemporaryItems drag thumbnails have no Windows counterpart. The same as the Electron Windows build (shared/attach.ts, which app/prompt_attach.go ports and is checked against). | open; the Mac-path tests skip on Windows (p8_attach_drop, prompt_drop, prompt_thumbs) |
| W-P2 | Updates: the MyGo app on Windows tells of a new release and opens the release page (core/update · Supported is Mac-only); it does not install it itself. W6b (P6's helper-copy updater, uncommitted in cookrew-wt/mygo-p6) and the feed's signing are not in 0.8.0. The Electron 0.7.x build's electron-updater does install 0.8.0 (native-windows.yml · package proves the NSIS update in place). | open |
| W-P3 | The remote desktop picker's chosen tab in the Glass skin draws a light blue fill on Windows (TestSourcePickerTabsWearTheTheme, run 47785453327: 134,193,235 at 256,144). Not MyGo's Selected paint (the tab now uses AccessSelected, which removed nothing there). Cosmetic, one sheet, one skin. | open; the test skips on Windows |
| W-P4 | On Windows a skin's own face (Glass's mono, POI's Plex Sans, the serif skins) draws the Chinese and emoji it lacks in the system's own fallback, which Windows picks by the user's locale (Yu Gothic UI on an English or Japanese Windows, YaHei on a Chinese one), not always Microsoft YaHei UI. The app's own stacks (Serif, Sans, Mono) do name YaHei and Segoe UI Emoji. p5's draw-site fix (a0fe2b6a, unpushed) did this per draw site; it conflicts with the themes' rule that k.Face is the renderer's face. | open |
