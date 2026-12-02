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

## Rules for every lane

- Behaviour as Electron's: read the renderer and `src/main` handler, port the
  same flow; a test that drives it (Tester or `TestRealCookrewd*`).
- No GUI on the owner's desktop: sandbox runs hidden (`COOKREW_SHELL_HIDDEN=1`
  or `-sandbox` with the window hidden), never a launch loop, never the owner's
  account or running app.
- Mark each row done here with the commit, or say why it cannot be done.
