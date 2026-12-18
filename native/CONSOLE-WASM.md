# console.cookrew.dev: React → Wasm (MyGo) gap audit

Branch `slim/console-wasm` (based on dev 8cf55ae2f, 0.8.133). Audited 2026-12-19.

- **React** = `npm run console:build` (vite.console.config.ts, src/renderer/console.html → console-main.tsx).
- **Wasm** = `npm run console:wasm` (`go tool mygo build -platform web` → scripts/console-wasm.mjs).

## How this was checked

Both consoles were built locally with loopback hosts (`COOKREW_CONSOLE_LOCAL=1`,
`COOKREW_API_ORIGIN`/`COOKREW_AUTH_ORIGIN` on 127.0.0.1, `COOKREW_RELAY_ORIGINS=`), so nothing went to the
production hosts. They ran in a headless Chrome 159 with its own throwaway profile. The scripts:

| script | what it drives | result |
|---|---|---|
| `parity/console-wasm-check.mjs` | deploy files, headers, CSP, React→Wasm worker hand-over, cold/warm/throttled load, `/invite/<token>`, `/pair`, Sign in | **23/23 PASS** (after the Sign in coordinate fix, commit 4763c4b02) |
| `parity/console-wasm-machine.mjs` + `TestConsoleWasmFixture` | signed in through the fixture's auth host → the gate's password → the machine read through the relay → entered (`/d/<id>`) | **5/5 PASS** |
| `parity/console-wasm-attach.mjs` (new) + `parity/preview.mjs` | prompt-box drop, paste into the prompt, paperclip, drop on an agent in full: bytes arrive, sha256 equal | **5/5 PASS** on this branch; **3 FAIL** on 8cf55ae2f (the 12-03 bug reproduced: the terminal got `/mygo-drop/2/Screenshot\ full.png`) |
| scratch CDP runs | first load (both), offline reload (both), terminal paste and typing | below |

Limits of these checks:
- The fixture's fake Mac (`parity/oracle/fake-mac.mjs`) answers only pair and fleet. Once a machine is
  entered it shows `api: 404` for `/api/workspace`, `/api/events`, …. So the inside of a machine was
  driven with `parity/preview.mjs` (the demo cast, `?machine=preview`, no console shell) instead.
- preview.mjs is plain HTTP/1.1. The page keeps 4 SSE streams open, and preview leaves some calls
  unanswered (`/api/presets`, `/api/room`, `/api/events/query`). That fills Chrome's 6 connections per
  host, so after the first terminal write later writes queue forever. This is a fixture artifact, not
  a console bug: production's API is HTTP/2. **It still has to be confirmed on the real domain.**
- Not checked live: a real Mac behind the real relay, phones (iOS Safari memory with a 45 MB module),
  Firefox and Safari.

## First load

Served by `parity/pages-serve.mjs` (brotli q5, like Pages), cold cache and an isolated tab, 1180×760.

| | React | Wasm |
|---|---|---|
| on the wire, signed-out page | **0.15 MiB** (the machine chunk loads lazily, about +1.1 MiB br when a machine opens) | **9.21 MiB** (module 9.05 MiB br in 6 immutable parts of ≤8 MiB; 47.1 MB raw) |
| to drawn, local | 0.86 s ("Sign in" in the DOM) | 1.26 s to canvas (0.36 s to first frame per console-wasm-check) |
| to drawn, 40 Mbit/s · 40 ms | 0.85 s | **2.7 s** |
| warm load | worker cache | 0.38 s, 0 KiB on the wire, 6/6 parts from the HTTP cache |
| offline reload after one visit | drawn (worker) | drawn (worker shell + parts from the HTTP cache) |
| whole deploy | 84 files, 4.0 MB raw / 1.3 MB br | 20 files, 48 MB raw / 9.7 MB br |

On a slow or mobile line the first visit is the main regression: about 9 MiB before anything shows.
Every later visit is about the same as React.

## Gap table

Legend: **OK** = the Wasm console does it (checked as noted) · **FIXED** = a gap this branch closed ·
**GAP** = missing, with a blocking flag (B = blocks the switch, M = should land soon after, L = later/minor).

| feature / flow | React console | Wasm console | gap | fix plan |
|---|---|---|---|---|
| Signed-out page, Sign in | ConsoleShell, console-gate.ts | drawn on canvas; press starts `/v2/auth/requests` | OK (check.mjs) | — |
| Sign-in round trip, session kept, other tabs follow | console-session.ts | core/console session.go; `storage` + `visibilitychange` listeners (console_web.go) | OK (machine.mjs) | — |
| Gate (account password / passkey) | console-gate.ts | p3_gate.go, webPasskey | OK for password (machine.mjs); passkey not driven | try a passkey on the real domain |
| Device key (IndexedDB `cookrew-device`) | device-key.ts | console_js.go, same store, so one device for both | OK by code | — |
| Devices level: machines, live read through the relay | ConsoleDevicesView | p6_rooms_devices / console_pages.go | OK (machine.mjs) | — |
| Devices level: **header tools** (search every machine `/`, BOARD, account & security menu) | ConsoleHeaderTools.tsx (488 lines, 12-05) | not on the Devices level (screenshot: avatar only) | **GAP B** | port onto the console's Devices header; console-search.ts is the logic |
| Devices level: **prompt box** ("New agent in …", pick a machine and workspace, "No machine to start an agent on yet") | ConsolePrompt.tsx (268, 12-05) | none at the Devices level | **GAP B** | reuse the machine Store's globalPrompt with a where-picker |
| Shared with you: other accounts' sandboxes in the device row | SharedSandboxFrames.tsx | p7_rooms_devices.go / p6_member_room.go | OK by code (ledger [x]) | drive once on the real domain |
| A member's room (another account's sandbox) | ConsoleRoomApp.tsx (12-10) | console_room.go | OK by code | — |
| Owner's room on the canvas (avatars, SHARE) | ConsoleOwnerRoom.tsx (12-05) | p7_card_room_tools / p7_room_sheet | likely OK; no Go test names it | parity shot |
| Room work view (capsule, task cards, composer, handoff preview) | room-chat/work/* (~1,300 lines, 12-18) | room_desk*.go (12-18) | port is the same day; HandoffPreview, WorkLists, ContextPanel not matched by name | **M**: side-by-side review of room_desk vs work/* |
| Room welcome ("Welcome to this Room", GOT IT) | RoomWelcome.tsx | none | **GAP M** | port (small; shared/room-welcome.ts) |
| "@x joined the Room" notice | RoomJoinedNotice.tsx | none | **GAP M** | port (small) |
| Guides in the HITL box (`/api/guides`, agent cursor) | GuideCards.tsx (12-08) | none (not in the desktop app either) | **GAP M** (app-wide) | port into m17_hitl_* |
| Mark read / Later beside a card's × | BarMarks.tsx | store.go has Mark read; "Later" copy differs | **verify L** | parity shot |
| Agents, cards, full view (CHAT / LOG / LIVE) | the app chunk | same Go UI | OK (preview, screenshots) | — |
| Terminal: typing | xterm.js | term_grid.go (charmbracelet/x/vt) | OK (first write reached `/raw`; see HTTP/1.1 note) | confirm on the real domain |
| Terminal: **Paste** | xterm | ignored the Paste command | **FIXED** 0538425ab | — |
| Terminal: select and copy text | xterm selection + clipboard addon | no selection in the grid | **GAP M** | selection in term_grid (drag → copy event) |
| **Drop a file/screenshot on an agent in full** | bytes saved, path pasted | pasted `/mygo-drop/<n>/<name>` (the 12-03 bug) | **FIXED** 2ef04ab75 | — |
| Drop on the prompt box, folded face, card reply, terminal pane, artifacts | bytes | pathsForDropped / Remote.KeepFile read MyGo's /mygo-drop FS | OK (attach.mjs: prompt box; others the same road) | — |
| **Paste a screenshot** (prompt, card reply, full view, terminal) | clipboard-image.ts | MyGo web keeps only text formats, so the picture was lost | **FIXED** 001600eed (+ terminal 0538425ab) | — |
| **Paperclip** (pick files) | `<input type=file>` | "Could not open the file dialog: this window has none yet" | **FIXED** 8bc020363 | — |
| Copy buttons (COPY LINK, …) | navigator.clipboard | MyGo WriteText → navigator.clipboard.writeText | OK by code | — |
| On-screen Paste buttons (tray's paste key) | navigator.clipboard.readText | MyGo ReadText = the page's own last copy/paste only | **GAP L** | ask navigator.clipboard.readText from the press |
| Browser cards (layout stream, picture fallback) | LayoutFrame.tsx / MobileBrowserFrame | p2_replica (ledger [~] ReplicaFrame) | partial | **M**: finish ReplicaFrame |
| Artifacts (shelf, open, keep a dropped file) | the app chunk | same Go UI; KeepFile sends bytes | OK by code | — |
| Phone companion / pairing (`/pair`, pair code) | ConsolePairPage, console-pair.ts | p5_console_pair_page.go | OK (`/pair` loads; flow has Go tests) | — |
| Invite links (`/invite/<token>`, `#token`) | console-invite-token.ts | core/console/invite_token.go | OK (check.mjs: token taken off the address, kept for the tab) | — |
| Sandbox share / guest | ShareOnSave, guest sheets | p4_guest_share, sandbox_share.go | OK by code (ledger) | — |
| Routing / sandbox hosts | routing panel, sandbox-hosts | routing*.go, p5_sandbox_hosts*.go | OK by code (oracle tests) | — |
| Deep links `/`, `/d/<machine>…`, `/invite`, `/pair`, `/auth/complete` | console-route.ts | core/console route.go (same four kinds, oracle tests) | OK | — |
| Back/forward | console-router.ts | pushState + popstate (console_web.go) | OK by code | — |
| Push notifications | console-push.ts | m17_push_js.go | OK by code; not driven | try on the real domain |
| Newer build notice | console-version.ts, NewerBuild | m17_newer_js.go (`cookrew-build`, version.json) | OK by code | — |
| Service worker | register-worker.ts | registerConsoleWorker (console_web.go) | OK; React→Wasm hand-over passes on the second load | — |
| PWA manifest, icons | src/renderer/public | copied by console-wasm.mjs **from src/renderer/public** | OK; **blocks deleting the renderer** | move `public/` (icons, manifest, note-connect.js) somewhere the Wasm build owns |
| CSP | `script-src 'self'` | + `'wasm-unsafe-eval'`; the boot shim gives MyGo's `new Function("")` a no-op | OK (no policy refusals) | MyGo fix upstream would drop the shim |
| Offline | worker cache | worker shell + parts from the HTTP cache | OK (offline reload draws) | — |
| First-load size | 0.15 MiB | 9.21 MiB | **GAP M** (not functional) | trim the module (strip, drop unused fonts/locales), or a splash while it streams |
| "Not built to reach Cookrew" page | consoleParts === null | console.ReadConfig nil → machine page | L | — |

### Blocking before Phase C

1. **Devices-level header tools** (search every machine, BOARD, account menu): ConsoleHeaderTools.tsx.
2. **Devices-level prompt box**: ConsolePrompt.tsx.
3. **Confirm on the real domain** what the local fixtures can't show: a real machine's terminal over
   HTTP/2 (several keystrokes, paste), passkey gate, push.

Not counted as blocking (decide): Room welcome/joined notice, GuideCards (the desktop shipped without
these too), terminal text selection, ReplicaFrame's remainder, first-load size.

## Commits on this branch

| commit | what |
|---|---|
| 4763c4b02 | parity scripts: Sign in moved under the brand card (y 428 → 487) |
| 2ef04ab75 | a file dropped on an agent in full sends its bytes (the 12-03 `/mygo-drop` bug) + Go test |
| 001600eed | a pasted screenshot is attached (page holds the paste's image Files; `app.PastedPictures`) + Go tests |
| 31317c4de | `parity/console-wasm-attach.mjs` and preview.mjs's `/api/attachments` |
| 8bc020363 | the paperclip opens the browser's file picker (`PickToSend` on web) + Go test + Chrome check |
| 0538425ab | Paste in the browser terminal grid + Go test |

Verification on this branch:
- `go build ./...` is green for darwin/arm64, linux/amd64, windows/amd64 and js/wasm (go1.27.4), and
  `GOOS=js go vet .` is clean.
- `go test ./...` on darwin: 15 packages ok. In `app`, 25 tests fail, and the **same 25 fail on
  8cf55ae2f** (run side by side), so none come from this branch. They are pre-existing: the console
  tests wait for the old sign-in page (it now has the brand card), pixel drift in the route and bar
  (TestP7Parity*, TestChatParity, TestItemParity), and TestNameFromPromptMatchesRenderer.

## Before the renderer can be deleted

- Phase C switch (package.json `console:build`, release.yml web-deploy, sw.js path).
- `scripts/console-wasm.mjs` reads `src/renderer/public/{manifest.webmanifest, icons, note-connect.js}`: move them.
- The parity/oracle tooling (`parity/oracle/reach.mjs`, `ref-*.mjs`, PORTING.md) measures against
  src/renderer. It becomes history once the renderer goes.
- The Electron fallback (`COOKREW_MYGO=0`, electron.vite.config.ts, scripts/mygo-graft.cjs) also builds
  the renderer.
