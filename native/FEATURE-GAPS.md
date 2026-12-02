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
| A8 | Cloud sandbox hosts: create / destroy / list (routing/sandbox-hosts.ts) | sandbox:create, sandbox:destroy, sandbox:list | P5 — flow done `743b04b5`; host + UI open (below) |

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

## Rules for every lane

- Behaviour as Electron's: read the renderer and `src/main` handler, port the
  same flow; a test that drives it (Tester or `TestRealCookrewd*`).
- No GUI on the owner's desktop: sandbox runs hidden (`COOKREW_SHELL_HIDDEN=1`
  or `-sandbox` with the window hidden), never a launch loop, never the owner's
  account or running app.
- Mark each row done here with the commit, or say why it cannot be done.
