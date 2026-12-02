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
| B1 | ⌘W closes the topmost card before the window (app:cmd-w) | P9 |
| B2 | Daemon gone → a sheet in the Go view, not only a log line | P9 |
| B3 | Accessibility status for remote control (isTrustedAccessibilityClient) | P9 |
| B4 | Touch ID unlock (LocalAuthentication via cgo, promptTouchID over the ask) | P9 |
| B5 | `cookrew-machine://` scheme registered by the app | P9 |
| B6 | Browser cards: per-card session / cookie vault story | P9 |
| B7 | Encoder / capture-host / settings-guide windows (guide:* channels) | P9 |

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
