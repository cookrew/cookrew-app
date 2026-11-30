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
| P1 | Look: skins × light/dark, CSS tokens, textures, fonts, icons | oracle-equal palettes; swatch screen diff under budget |
| P2 | Shell: Header, Dock, zoom frame (Devices → Workspaces → Agents → card) | first-screen pixel diff under budget on fixture data |
| P3 | Canvas: cards, cables, selection, card menu, board search | flows: select, drag, connect, rename, close |
| P4 | Terminal overlay + transcript view + global prompt | type into an agent, read transcript, prompt routing |
| P5 | Browser layer, artifacts, attachments, checkpoints timeline | open/cast a browser card, attach files, rewind |
| P6 | Sheets & settings: account, enrol, gate, launch, payment, import | each sheet's flow replays |
| P7 | Console specifics: auth gate, machine picker, pairing, service worker parity | console flows against a local registry |
| P8 | Packaging, signing, auto-update, replace Electron in release | `publish preview` runs the MyGo app |

The renderer stays the shipping UI until P8; nothing here changes what
users run before then.
