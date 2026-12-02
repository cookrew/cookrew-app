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
| A3 | Card history paging: checkpoints and turns (role-checkpoint.ts) | trace:page, turn:page | P4 · **no gap**: the only caller is saveRoleFromCheckpoint's numeric branch, and nothing reaches it — CardMenu passes the TurnRecord it read with turn:history, and SaveRoleInline (the numeric caller) is retired and rendered nowhere (2026-11-03). Native does the live flow (card_menu.go: ListTurns → the picked record → role:save), held by TestCardMenuFlow. |
| A4 | "Latest changed" bus (latest-changed-bus.ts) | trace:latest-watch, trace:latest-changed | P4 · **done 883612d3**: Owner.FollowTail watches, reads on each trace:latest-changed for its id, 10 s backstop, unwatches (TestFollowTailRidesTheLatestPush / WithoutTheWatch; TestRealCookrewd takes and lets go the watch). |
| A5 | Terminal overlay scroll seed (TerminalOverlay.tsx, live-scroll.ts) | pty:seed | P4 · **done 1eb71603**: source.Seeds (Owner pty:seed, Remote /seed), live-scroll.ts's policy on liveTerm, MyGo terminal OnScroll (TestP4LiveView*, TestP4GhosttyKeepsTheSeed on libghostty-vt; TestRealCookrewd asks pty:seed). Short of the renderer: while the pane's program takes the mouse MyGo gives it the wheel (OnScroll not asked), and a wheel held for the seed is not replayed (no ScrollBy in MyGo's terminal API). |
| A6 | Browser layer live stream token (BrowserLayer.tsx) | browser:stream-token | P4 · **not ported, by design**: the token only authorizes the WebSocket fallback (127.0.0.1:8639, ?desktopToken=) that useBrowserStream dials when the port goes unanswered — "a desktop without the port (an older preload)". Native streams over that port (OpenCast → browser-stream:open → owner-ports), the path that needs no token, and app and daemon ship in one bundle, so the older-preload case cannot arise. Porting it would add a WebSocket client to go.mod and the companion port to the app for no reachable case. Related, open: native has no first-frame deadline (FIRST_FRAME_TIMEOUT_MS 4 s) or redial when a cast line fails (app/cast.go) — its own row if wanted. |
| A7 | Card menu folder pick (CardMenu.tsx) | dir:pick | P4 · **done 127bebcc** (already wired: main.go's PickWorkspaceFolder = Dialog.Open{Directory}, card_menu.go's Browse… → terminal:set-cwd; the audit matched the channel string only). TestP4CardMenuBrowse drives pick / cancel / picker error / no picker. |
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
