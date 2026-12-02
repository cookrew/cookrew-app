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

## Rules for every lane

- Behaviour as Electron's: read the renderer and `src/main` handler, port the
  same flow; a test that drives it (Tester or `TestRealCookrewd*`).
- No GUI on the owner's desktop: sandbox runs hidden (`COOKREW_SHELL_HIDDEN=1`
  or `-sandbox` with the window hidden), never a launch loop, never the owner's
  account or running app.
- Mark each row done here with the commit, or say why it cannot be done.
