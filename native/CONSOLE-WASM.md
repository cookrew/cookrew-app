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
| `parity/console-wasm-machine.mjs` + `TestConsoleWasmFixture` | signed in through the fixture's auth host → the gate's password → the machine read through the relay → entered (`/d/<id>`); then on the Devices level: `/` + query + Enter opens an agent in full and a browser on the items side, Esc/Esc, ⋯ · Account & security and the avatar's menu reach the auth host's `/account`, the prompt box makes one agent (the fake Mac's log) | **12/12 PASS** (was 5; 7 claims added 12-19) |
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
| to drawn, 40 Mbit/s · 40 ms | 0.85 s | **2.7 s** (12-19 after the cuts below: **2.2 s, 8.36 MiB**) |
| warm load | worker cache | 0.38 s, 0 KiB on the wire, 6/6 parts from the HTTP cache |
| offline reload after one visit | drawn (worker) | drawn (worker shell + parts from the HTTP cache) |
| whole deploy | 84 files, 4.0 MB raw / 1.3 MB br | 20 files, 48 MB raw / 9.7 MB br |

On a slow or mobile line the first visit is the main regression: about 9 MiB before anything shows.
Every later visit is about the same as React.

### First-load size: where the bytes are (read-only audit, 12-19, at e2380ef0b)

How it was measured: brotli q5 (as Pages serves) with node's zlib. `go tool nm -size` does not read a
wasm module ("unrecognized object file"), so code was attributed from the module's own `name` section.
**The shipped module has no name section**: `mygo build` already strips it. So an unstripped copy of the
same program was built with plain `GOOS=js go build` (47.4 MB raw / 9.47 MiB br vs 45.2 / 9.07 shipped)
and used only for attribution. Embeds come from `go list -deps` EmbedFiles. Marginal costs come from
probe programs (an empty js main ± one import, `-s -w`). Nothing in the repo was changed for this.

| what the first load carries | raw MB | br MiB | share |
|---|---:|---:|---:|
| **wasm module** (6 parts of ≤8 MiB, compressed one by one: 9.10; whole: 9.07) | 45.24 | 9.07 | 98% |
| · code section | 26.41 | 5.09 | 55% |
| ·· cookrew `native/app` (+zoom, sorbetavatar): 6,714 functions, the shared UI | 9.79 | 1.82 | 20% |
| ·· mygo (ui 0.57, shader 0.10, svg 0.09, text 0.07, raster, gpu, web…) | 5.62 | 1.25 | 14% |
| ·· Go runtime, reflect, internal | 2.23 | 0.44 | 5% |
| ·· crypto/* (tls, x509, fips140 nistec/mlkem/mldsa, hpke…) | 2.12 | 0.42 | 5% |
| ·· net, net/http, http2 | 1.25 | 0.27 | 3% |
| ·· encoding/* (json v2…) | 0.93 | 0.20 | 2% |
| ·· cookrew `native/core/*` (console, source, seal2, api, ftps, shell, desk) | 0.79 | 0.16 | 2% |
| ·· image/*, x/image/draw | 0.50 | 0.11 | 1% |
| ·· go/parser, go/ast… (mygo's shader compiler, at run time) | 0.43 | 0.08 | 1% |
| ·· x/text code (tables are in data) | 0.37 | 0.09 | 1% |
| ·· charmbracelet vt / ultraviolet + uniseg (the terminal grid; **no libghostty in the js build**) | 0.30 | 0.05 | <1% |
| ·· go-aac | 0.12 | 0.03 | <1% |
| ·· other std/deps | 2.65 | 0.53 | 6% |
| · data section: rodata (pclntab, type data, strings, Unicode/collation/i18n tables) + embeds | 18.77 | 3.98 | 43% |
| ·· of it, `//go:embed` files: 33 files | 2.87 | ≈0.55 | 6% |
| ··· avatars.json | 1.24 | 0.08 | |
| ··· p2_replica_stage.js (also shipped as /assets/replica.js, below) | 0.78 | 0.13 | |
| ··· fonts: nunito 0.26, nunito-heavy 0.13, inter 0.12, jetbrains-mono 0.07 (TTF) | 0.58 | 0.25 | 3% |
| ··· the rest (tokens, emoji order, icons, shaders, brand PNG/SVG, l10n) | 0.27 | ≈0.09 | |
| **assets/replica.js** (`<script defer>` on every load) | 0.78 | 0.13 | 1.4% |
| wasm_exec, console-boot, index.html, sw.js, manifest | 0.03 | 0.01 | — |
| **total** | ≈46.1 | **≈9.24** (9.21 before the two fixes) | |

Concrete cuts, not applied (estimates; "probe" = measured on a probe program, the rest are reasoned):

| cut | how | est. saving, br MiB | confidence |
|---|---|---:|---|
| `-ldflags=-s -w` | already done: `mygo build` strips (no name section; plain build is 2.2 MB raw / 0.4 MiB br larger) | 0 | measured |
| drop `golang.org/x/text/collate` from js | its only users are `app/pet_pick.go`, `app/watch_logic.go`: a `!js` file, or on web `Intl.Collator` through syscall/js | **0.6–0.75** (probe: +2.14 MB raw, +0.75 br, some of it language tables shared with other code) | probe |
| don't ship the replica stage twice | it is in the module (`//go:embed p2_replica_stage.js`) **and** loaded as `/assets/replica.js`; keep one. Loading it only when the first browser card shows takes the other copy off the first load too | 0.13, then 0.13 more | measured sizes |
| AAC/MP4 decoders desktop-only | `app/prompt_voice.go` imports `mygo/audio/aac`, `/mp4` for its own decode; a browser decodes with WebAudio `decodeAudioData` | 0.17 (probe) | probe |
| lazy fonts | embed nothing on js: fetch the 4 faces (as WOFF2, ~30% smaller) after the first frame, nunito-heavy on first use; the sign-in page needs one face | 0.2 off the critical path (0.07 less in total with WOFF2) | measured TTF sizes |
| lazy `avatars.json` | fetched with the first face drawn, not in rodata | 0.08 | measured |
| desktop-only packages out of the js build (build tags) | `native` (main) imports `core/shell` in files without tags (shell_clipboard.go, shell_identity.go, connect_web.go…), which brings `core/desk` and `x/image/draw`; the Windows/watch/crash/launch/update/routing code inside `app` is only ~0.24 MB raw | 0.1–0.25 (probe for `core/shell` alone: +0.23, most of it shared with `app`) | probe + names |
| a fetch client instead of `net/http` on js | in the browser net/http runs on fetch anyway, but it links crypto/tls, x509, http2 (`core/ftps` imports tls too) | 0.25–0.4 | reasoned from the code table |
| precompiled shaders (MyGo upstream) | `mygo/internal/shader` and `ui/shader` parse Go source at run time (go/parser, go/ast, shaderir/interp) | 0.1–0.15 | names |
| `wasm-opt -Oz` (binaryen) on the module | after the Go link; not installed here, so unmeasured. Go's wasm usually shrinks 5–15% | 0.3–0.6 | unmeasured |
| fetch the 6 parts in parallel | the boot already compiles while streaming (`instantiateStreaming` over the parts' concatenation) but fetches the parts **one after another**: start all 6, read them in order | 0 bytes; about 5 round trips less | reasoned |
| a drawn splash while the module streams | index.html paints the brand card in CSS before the wasm runs | 0 bytes; first paint ≈ React's | reasoned |

Together the measured/probed cuts (collate, replica twice, AAC, fonts, avatars) come to about
1.3–1.5 MiB, from ≈9.24 to ≈7.8–7.9 MiB br. With the reasoned ones (net/http, build tags, shaders,
wasm-opt) about 6.5–7 MiB. The floor is set by `native/app` + mygo (≈3.1 MiB br of code) and their
rodata, which is shared UI, not dead weight.

### Cuts applied (12-19 08:40–09:10, rebased on dev 1ead469f8)

Measured after each commit: brotli q5 of what the first load fetches (`/tmp` script, same method as
above). Timings: 40 Mbit/s · 40 ms, cold cache, `pages-serve.mjs`, median of 3, against the branch as
it stood before these cuts (backup/console-wasm-pre-rebase, built the same way).

| commit | cut | first load, br MiB | measured how |
|---|---|---:|---|
| (base, rebased) | dead-code deletion on dev already in | 9.19 module + 0.13 replica.js | |
| 2c6204ae4 | `Intl.Collator` on js, x/text/collate `!js` only | 8.70 (−0.49) | go list: no x/text/collate on js; pet/sort tests pass |
| 0e5d5e142 | replica bundle off the first load: `<meta name="cookrew-replica">` + sha384, `<script>` added when a stage opens | 8.42 (−0.28: −0.15 embed, −0.13 script) | Chrome under the build's `_headers`: no request on load; pinned load sets `p2Replica`; a wrong pin is blocked |
| cb9719d9c | spoken replies decoded by the browser (`decodeAudioData` → `audio.NewSound`); go-aac, mygo/audio/mp4 `!js` only | 8.36 (−0.06) | a real AAC/m4a (`afconvert`) decoded in Chrome: 1.2506 s vs afinfo 1.250612 s, peak 0.66 |
| 4be38441e | the six parts fetched at once, read in order | 8.36 (0 bytes) | page shown **3508 → 2218 ms**, all parts in 2912 → 2027 ms |

console-wasm-check: "a first visit on a 40 Mbit/s, 40 ms line — 2.2 s to the first frame, 8.39 MiB on
the wire" (it said 2.7 s / 9.21 MiB before); warm load 337 ms.

Estimates that did not hold, so not applied:

- `wasm-opt -Oz` (binaryen 123, from its release tarball in a temp dir): raw 44.5 → 41.1 MB, but brotli
  **8.33 → 8.41 MiB, larger**. What it removes brotli already removed. Not worth a CI dependency.
- `core/shell` + `core/desk` out of the js build: done in a scratch change (connect_web's nil
  `daemonBridge` was their only js use) — **0 bytes**: the linker already dropped them. Reverted.
- AAC/MP4 saved 0.06, not the probe's 0.17; collate 0.49, not 0.6–0.75. Probes on an empty main
  overstate what the real program sheds, because the linker keeps only what is reached.

What is left would take real refactors: net/http → a fetch client in core/api, console, source, seal2 and
app (crypto/tls and x509 come with net/http's types; est. 0.25–0.4); lazy fonts as WOFF2 (≈0.26 off the
critical path, needs MyGo to take a face after start); a CSS splash so the first paint does not wait for
the module (0 bytes, first paint ≈ React's). ≤ 7 MiB is not reachable with the cheap cuts.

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
| Devices level: **header tools** (search every machine `/`, BOARD, account & security menu) | ConsoleHeaderTools.tsx (488 lines, 12-05) | console_header_tools.go + console_search.go: the box (needs-you count, `/`), BOARD over every lit machine (kind chips, sections, ↑↓ Enter, Esc), ⋯ (N/M working, Account & security, Skin, Full screen, Refresh), the avatar's menu; drawn with the desktop's board rows and ⋯ rows | **FIXED** f4e011047 (Go tests + machine.mjs) | — |
| Devices level: **prompt box** ("New agent in …", pick a machine and workspace, "No machine to start an agent on yet") | ConsolePrompt.tsx (268, 12-05) | console_prompt.go: under the lifted bar, the seed at its end, harness chip (that machine's presets, last used first), where chip, Enter/→ → `POST api/terminals?seat=` through the relay, madeLine's words | **FIXED** e2380ef0b (Go tests + machine.mjs) | — |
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
| First-load size | 0.15 MiB | 9.21 MiB (≈9.24 with the two fixes) | **GAP M** (not functional) | see "First-load size: where the bytes are" below |
| "Not built to reach Cookrew" page | consoleParts === null | console.ReadConfig nil → machine page | L | — |

### Blocking before Phase C

1. ~~Devices-level header tools~~ (f4e011047) and 2. ~~Devices-level prompt box~~ (e2380ef0b): done,
   checked with Go tests and in Chrome against the fixture.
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
| f4e011047 | Devices level's bar: search every machine, BOARD, ⋯, account menu (`Runtime.OpenAt` for an item) + Go tests + 5 Chrome claims |
| e2380ef0b | Devices level's prompt box "New agent in …" (fake Mac answers `api/presets`, `api/terminals`) + Go tests + 2 Chrome claims |

Verification on this branch (12-19, after e2380ef0b):
- `go build ./...` green for darwin/arm64, linux/amd64, windows/amd64, js/wasm with go1.27.4.
- `go test ./...` on darwin: every package but `app` ok; `app` has 25 failures, and running those 25
  on 9388a2f4f (a worktree) fails the identical 25, so the two fixes add none. New tests pass:
  TestConsoleSearchRows, TestConsoleSearchSteps, TestConsoleHeaderTools, TestConsolePromptWords,
  TestConsolePromptBox, TestConsolePromptRefused, TestConsolePromptNoMachine, TestRuntimeOpenAt.
- Chrome 159 headless (throwaway profile, `*.cookrew.dev` mapped to nowhere), console built with
  loopback API and `auth.cookrew.test`: console-wasm-machine.mjs 12/12. console-wasm-check.mjs was
  not rerun (it needs a fresh React build; nothing it covers changed).

Verification before (12-19, the gap audit):
- `go build ./...` is green for darwin/arm64, linux/amd64, windows/amd64 and js/wasm (go1.27.4), and
  `GOOS=js go vet .` is clean.
- `go test ./...` on darwin: 15 packages ok. In `app`, 25 tests fail, and the **same 25 fail on
  8cf55ae2f** (run side by side), so none come from this branch. They are pre-existing: the console
  tests wait for the old sign-in page (it now has the brand card), pixel drift in the route and bar
  (TestP7Parity*, TestChatParity, TestItemParity), and TestNameFromPromptMatchesRenderer.

## The renderer is deleted (owner, 2026-12-20)

- release.yml web-deploy builds only the Wasm console; `console:build` and vite.console.config.ts are gone.
- The icons, manifest and note-connect.js live in `resources/console-public/`.
- The Mac's LAN page is this same web build with `COOKREW_CONSOLE_PAGE=lan` (scripts/lan-page-build.mjs →
  out/lan-page, packaged beside out/daemon): `<meta name="cookrew-machine" content="self">`, the server adds
  `<meta name="cookrew-slug">`, and the page reads its own origin with the pairing token from `?token=` /
  `#pair=` (connect_web.go · lanClient). machine-guest's page assets come from out/lan-page too.
- The oracles that compared Go against React (parity/oracle/*, ref-*.mjs, the Go *_oracle_test.go that
  ran them) are gone; the ones against src/shared and src/main stay. The parity PNGs and
  parity/ref-fixture data stay: Go tests read them, though nothing regenerates them now.
- The Electron app is no fallback any more: `COOKREW_MYGO=0`, `dist:win:electron` and the Linux
  Electron launch script are refused or gone.
