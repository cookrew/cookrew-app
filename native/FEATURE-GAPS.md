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
| A3 | Card history paging: checkpoints and turns (role-checkpoint.ts) | trace:page, turn:page | P4 |
| A4 | "Latest changed" bus (latest-changed-bus.ts) | trace:latest-watch, trace:latest-changed | P4 |
| A5 | Terminal overlay scroll seed (TerminalOverlay.tsx, live-scroll.ts) | pty:seed | P4 |
| A6 | Browser layer live stream token (BrowserLayer.tsx) | browser:stream-token | P4 |
| A7 | Card menu folder pick (CardMenu.tsx) | dir:pick | P4 (MyGo Dialog.Open exists: wire it) |
| A8 | Cloud sandbox hosts: create / destroy / list (routing/sandbox-hosts.ts) | sandbox:create, sandbox:destroy, sandbox:list | P5 — flow done `743b04b5`; host + UI open (below) |

## B. Shell (from SHELL-PARITY.md, 要做)

| # | Feature | Lane |
|---|---|---|
| B1 | ⌘W closes the topmost card before the window (app:cmd-w) | P9 |
| B2 | Daemon gone → a sheet in the Go view, not only a log line | P10 ✓ (crash_sheet.go) |
| B3 | Accessibility status for remote control (isTrustedAccessibilityClient) | P9 |
| B4 | Touch ID unlock (LocalAuthentication via cgo, promptTouchID over the ask) | P9 |
| B5 | `cookrew-machine://` scheme registered by the app | P9 |
| B6 | Browser cards: per-card session / cookie vault story | P9 |
| B7 | Encoder / capture-host / settings-guide windows (guide:* channels) | P9 |
| B8 | The sandbox host service behind `sandbox:list/create/destroy` (src/main/sandbox-host: E2B sessions, ledger, api/sandboxes, vm-boot) | unassigned — A8's flow is ported and waits on it |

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

## D. 交互（owner 21:59）

| # | 现象 | 根因 | 修复 | Lane |
|---|------|------|------|------|
| D1 | 工作区墙 tile 上的 artifacts 点不动：点扇面直接跳 ARTIFACTS 停点，扇面不展开、不能翻、点不开具体那一页；pocket 永远 1/N（0.7.1 真机复现，`/tmp/p6-tileqa/repro-*.png`） | 不是被别的命中区盖住（Tester 点 fan/pocket 都落在 `door-items`）：Go 的 `stop_workspaces.go · tile` 把整个 folder 做成**一扇门** `openArtifacts`，WorkspaceTile.tsx 的扇面状态（useSwipe、showFan/peeking、closeSoon 1s、pocket 的 front、faceTapOpensAgent）一样都没移植 | `29bd36ad`：`p6_tile_fan.go` 每张 tile 自己的状态；第一下打开扇面（升到整张 tile）、横拖/甩/横向滚轮翻页、再点开当前页（`openItem`）、鼠标离开 1s 收起；pocket → 该页所在的 artifacts（n/N）；头像第一下在 tile 里出 agent 卡、第二下进 agent；T3 的 >8px / ≥400ms 不算点击、悬停不展开。`p6_tile_fan_test.go` 5 条 Tester 真实点击路径（变异验证：去掉 8px/400ms/扇面状态都会挂）。真机修后 `/tmp/p6-tileqa/fixed-*.png` | P6 |
| D2 | T3 的 12px 死区环与 44px 下限 | workspace-card-demo 是 11-28 的 430×404 旧 tile；11-29 TS 改成 260 绘制、名字条 30、pocket 34 —— 44px 和死区环与现行 TS 几何冲突 | 未做，等 owner 定：要改就先改 TS 的 workspace-tile.css，再跟 | — |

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

Checked and the same in both: notifications and their click, tray rows, focus/blur to
the notifier, dialogs, ⌘V into a terminal, files dropped on a terminal, "/" opens the
board, the wall's keys. Push-to-talk (hold ⌘ 350 ms, ptt-machine.ts) and the zoom's
wheel crossing between agents and artifacts (ZoomView.tsx · crossSide) are not ported:
P2/P6 to take.

## D. 交互（owner 21:59）— real-device QA, first batch (P1, 22:20)

One `-sandbox` of /Applications/Cookrew.app 0.7.1 (MyGo), its own data and port,
real clicks and typing through computer-use on its pid; the Electron 0.6.111 copy
the same way. Shots: /tmp/p1-rq/shots (MyGo), /tmp/p1-rq/eshots (Electron).

| # | 现象 | 根因 / 状态 | Lane | SHA |
|---|---|---|---|---|
| D1 | New workspace: typed "QA ws" with Pinyin (SCIM.ITABC) on, pressed CREATE → saved as **"QA w s"** (the IME's preedit, with its syllable spaces, committed as text). mygo-08-typed.png shows the underlined "w s" in the field | the field commits the marked text verbatim when a press takes the focus; Electron comparison pending | P9 (MyGo text input) | — |
| D2 | A press right after another press that changed the view is lost: WORKSPACES in the dock after ARTIFACTS (mygo-12/13), the account "?" after closing ⋯ by a press outside (mygo-16); the same press again works (mygo-20, 22) | the known "click does not trigger" (P9 7019caf3 family), seen on the real window | P9 | — |
| D3 | First run: the stage's buttons (New workspace, the workspace doors, dock) are in the accessibility tree under the check page | to check whether a press reaches them through the page | P1 | — |
| D4 | ⋯ menu opens and a press outside closes it; New workspace sheet opens/creates; dock stops devices/artifacts/agents; account sheet | same as Electron (to confirm on Electron) | — | — |

QA hazard (not an app gap): the Electron copy run from `~/.cookrew/staged/0.7.1/previous.app`
downloads 0.7.1 and arms Squirrel's ShipIt (`~/Library/Caches/dev.cookrew.app.ShipIt`,
shared by bundle id) to replace **previous.app** on exit. Disarmed at 22:12
(launchctl remove + state moved to /tmp/p1-rq/shipit-removed; previous.app still
0.6.111). Second hazard, worse: Electron with a sandbox `HOME` has no login keychain, so its
first safeStorage write (SecItemAdd) asks macOS, which shows **"Keychain Not Found"
(Cancel / Reset To Defaults) on the owner's desktop** and blocks main (no window:
the ad-hoc clone at 22:12 and the repo build at 22:20 both hung there; sampled).
One such dialog was left up; computer-use may not touch SecurityAgent, so the owner
dismisses it with **Cancel** (never Reset To Defaults). Until a keychain-safe way is
agreed (e.g. a throwaway keychain made the default only for that process, or the
owner's go-ahead to use the real HOME), the Electron side of D is compared by
reading the renderer and src/main, not by running it; D1 stays "to verify".

## Rules for every lane

- Behaviour as Electron's: read the renderer and `src/main` handler, port the
  same flow; a test that drives it (Tester or `TestRealCookrewd*`).
- No GUI on the owner's desktop: sandbox runs hidden (`COOKREW_SHELL_HIDDEN=1`
  or `-sandbox` with the window hidden), never a launch loop, never the owner's
  account or running app.
- Mark each row done here with the commit, or say why it cannot be done.
