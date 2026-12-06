# Cookrew on MyGo — desktop and console, one Go UI

Rewrite of Cookrew's user interface with [MyGo](https://github.com/egoist/mygo)
(v0.10.0) native UI. Started fresh 2026-11-30 from `origin/dev` `bcdc41f4`.
The Asuka spike (`desktop/`) is gone: Asuka is abandoned upstream, MyGo is its
successor.

**Goal:** the UX flows do not change and the screens match the current React
renderer pixel for pixel (the renderer is the reference, not a suggestion).

## Shape

```
                       ┌──────────────────────────────┐
  desktop (darwin/…)   │ native/  Go + MyGo native UI │   console.cookrew.dev
  go tool mygo build ──┤  one view tree, two targets  ├── go tool mygo build -platform web
                       └──────┬───────────────┬───────┘
                 owner link    │               │  HTTP + SSE
            (fd, JSON lines)   │               │  /api/...         (desktop: loopback)
                       ┌──────▼───────┐       │  /api/m/<machine> (console: registry relay)
                       │  cookrewd     │◄──────┘
                       │ (src/main,    │
                       │  Node, as is) │
                       └──────────────┘
```

- **Backend unchanged.** `src/main` keeps running as `cookrewd`
  (`npm run daemon:build`, `src/main/daemon/entry.ts`). The native app takes
  the role of the Electron shell (`src/main/shell`): it launches the daemon
  with `COOKREWD_PARENT_PIPE=1` and holds the owner link
  (`src/main/daemon/owner-link.ts`, one JSON object per line: `invoke`, `send`,
  `window` → `result`, `event`).
- **The renderer is already an HTTP client** (`src/renderer/src/api-base.ts`):
  desktop asks its own machine at `/api/...`, the console asks the relay at
  `<api origin>/api/m/<machine id>`. The Go client keeps exactly that split
  (`native/core/api`).
- **Console = the same Go UI compiled to WebAssembly** (`-platform web`,
  MyGo's `internal/web` backend draws native UI on a canvas). No second UI.
- **Terminals:** MyGo's `plugins/terminal` (libghostty-vt) with `Conn` set to
  the daemon's PTY stream and `ResizeByConn`, so the daemon stays the owner
  of each session's size.
- **Browser cards:** desktop uses MyGo web views inside native UI
  (`docs/ui/web-view.md`); the console keeps the cast stream (frames over
  the relay), as today.

## Parity method

1. **Reference renderer:** the React renderer of *this* tree, served by vite
   against a fixture or the live daemon, captured with headless Chrome
   (CDP) at fixed sizes, themes and skins.
2. **Native capture:** `ui.NewTester` / the render plugin draws the same
   state offscreen at the same size and scale.
3. **Diff:** per-screen pixel diff with a budget (anti-aliasing only);
   anything above budget fails the parity test.
4. **TS as oracle for logic:** pure functions (layout, zoom, skins, rows)
   run in Node, their answers are fixtures the Go ports must match exactly.
5. **Flows:** each UX flow in `parity/flows/*.md` is replayed with
   `ui.Tester` (click/type by visible text) and must reach the same states.

Owner live-data screenshots stay out of git (`parity/ref/` is ignored).

## Run the parity loop

```
node scripts/site-demo/serve.mjs                        # the renderer on the demo cast, :5397
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
  --remote-debugging-port=9334 --user-data-dir=/tmp/crn-ref-chrome --no-proxy-server   # never the app's
node native/parity/oracle/{skins,avatars,icons,fleet}.mjs   # regenerate what the views read
go test ./app -run Parity -v                             # parity/out/<stop>.png and -diff.png
node parity/preview.mjs                                  # the console (wasm) on the demo cast, :18680
```

From `native/`, build with `go tool mygo build -platform web` and run
`node parity/preview.mjs --background-activity` to verify the background shell
panel. Open `http://127.0.0.1:18680/?machine=preview` at phone width. In Release
Room, tap Checker, then the card's avatar to open the full view. Tap **Shell
running · 1** and check that the panel shows **Build the console** and its
elapsed time. Tap **×** to close it.

What is lighter than the renderer by construction: the paper's grain and the
workspace's wash are bitmaps made once per size (the renderer repaints a
gradient grain and a double-masked layer), and a workspace's artifacts beyond
four rows scroll with only the rows in sight built (27 of 300 on the owner's
size; BenchmarkStops: 0.1–0.7 ms of CPU per frame).

## Layout

```
native/
  main.go            desktop entry (window, daemon launch)
  web.go             console entry (js/wasm)
  core/ownerlink/    owner link client (fd, JSON lines)
  core/daemon/       launch/stop cookrewd
  core/api/          HTTP + SSE client, machine scope (desktop vs console)
  look/              skins, tokens, textures (ported from skin-look.ts, styles.css)
  view/              screens and widgets, one Go file per React component group
  parity/            oracle scripts, fixtures, reference capture, diff tests
```

## Phases

| # | Scope | Done when |
|---|---|---|
| P0 | Scaffold, owner link, daemon launch, API/SSE client, both targets build | `go test ./...` green; desktop binary and `-platform web` build |
| P1 | Look: skins × light/dark, CSS tokens, textures, fonts, icons | **done** (tokens.json, avatars.json, icons.json generated from the renderer) |
| P2 | Shell: Header, Dock, the zoom's rest stops (devices, workspaces, agents, artifacts) | **done at rest** (TestParityStops: mean \|Δ\| 2.1–3.7/255 against the renderer on the demo cast; motion between stops not yet) |
| P2a | An agent's card on the crew (ShelfCard), its turn (turnViewOf), each face's own brush (ink-marks) | **done** (card parity 3.7/255; turnViewOf 2000/2000 and brush 1196/1196 equal to the TS) |
| P2b | The zoom's motion: the path value, blends between stops, the card stop | zoom-frame.ts · paint ported; stops reached by motion still diff under budget |
| P3 | Canvas: cards, cables, selection, card menu, board search | flows: select, drag, connect, rename, close |
| P4 | Terminal overlay + transcript view + global prompt | type into an agent, read transcript, prompt routing |
| P5 | Browser layer, artifacts, attachments, checkpoints timeline | open/cast a browser card, attach files, rewind |
| P6 | Sheets & settings: account, enrol, gate, launch, payment, import | each sheet's flow replays |
| P7 | Console specifics: auth gate, machine picker, pairing, service worker parity | console flows against a local registry |
| P8 | Packaging, signing, auto-update, replace Electron in release | **done for the bundle** (0.7.0): `Cookrew.app` runs this app; `publish preview` runs it; the updater is P9 |

0.7.0 ships this app as Cookrew's window:

```
Cookrew.app/Contents/
├── MacOS/Cookrew          this app      (go tool mygo build, native/)
├── MacOS/cookrewd         a plain node 24.19.0 (Electron 42's own Node; scripts/node-runtime.cjs:
│                                        nodejs.org, pinned sha256, strip -x) — node-pty is N-API
└── Resources/app/         out/daemon (the daemon's entry), node_modules (mac.asar: false)
```

No `Frameworks/`: Electron Framework, its helpers and Squirrel are gone. Against 0.7.3's
release (measured 12-03 on a release-config build, arm64): zip 149.7 → 77.2 MB, dmg
155.8 → 76.2 MB, installed 417 → 276 MiB (`du -sh`; the app folder's 15k files cost ~40 MB
of block rounding over their 122 MB, which the zip does not carry). Signed, cookrewd gets
the inherit entitlements (allow-jit, audio-input; electron-builder signs every non-root
binary so), which Node 24.19.0 runs JIT, Wasm and workers under; node-pty's `.node` is
signed with the same Team ID, so library validation passes. The shipped daemon's environment drops
`NODE_OPTIONS`/`NODE_PATH` (what Electron's fuses used to refuse). The fallback
`COOKREW_DAEMON_RUNTIME=electron` keeps Electron as cookrewd (ELECTRON_RUN_AS_NODE);
`core/daemon · BundleOf` reads both, and 0.7.x's `app.asar` too.

The bundle is still electron-builder's — same appId `dev.cookrew.app`, signing team,
entitlements, designated requirement and notarization — so TCC grants, the keychain
item and `~/Library/Application Support/cookrew` carry over, and a running Electron
build's Squirrel update installs this one like any other. Between packing and signing,
`scripts/mygo-graft.cjs` (afterPack) builds this app and swaps it in; the MyGo build
takes the bundle's version (`package.json`, or extraMetadata's for a preview) and appId,
written into `mygo.json` for that build and put back — so `package.json` is the one
version a release has, and a `go tool mygo build` by hand says `0.0.0-dev` rather than a
release number no bundle carries. `COOKREW_MYGO=0` builds the Electron
app instead (with `-c.mac.asar=true`: its fuses load only an asar). `npm run dist:mac`
builds cookrewd's bundle first: an app without `out/daemon` is refused, not shipped.

**Windows and Linux stay Electron** until their builds are taken over the same way: the
graft is macOS only, and `release.yml`'s Windows leg is unchanged.

Shipped, this app runs the bundle's daemon as the app in use (its own userData, herdr and
all: `entry.ts` accepts `COOKREW_RELEASE=1` only from inside the bundle); its own files
(window places, the ⋯ switches) go in `cookrew/mygo`, never over Electron's
`window-state.json`. `-sandbox <dir>` runs the same bundle isolated instead, which is how a
build is tried without touching the Cookrew in use: `SIGUSR1` writes the window to
`<dir>/shots/` and `SIGUSR2` runs `<dir>/drive.txt` (`away`, `workspace <name> <dir>`,
`shell <name>`, `type <text>`, `enter`, `sleep <s>`) — the same Store actions the buttons
make, for a smoke test of a downloaded app (`scripts/check-mygo-bundle.mjs` checks the
bundle itself).
