# 0.7.0: the bundle runs the MyGo app (P8)

Proof that `Cookrew.app` from electron-builder is the app the release ships, taken with
the local ad-hoc build (`CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac
--dir`), copied into a temp folder and started as `Cookrew.app/Contents/MacOS/Cookrew
-sandbox /tmp/crn-p8r -port 18751` — the bundle's own daemon, isolated, so nothing of the
Cookrew in use was touched.

| shot | what it shows |
|---|---|
| 01-first-look-around.png | the window at the workspaces stop ("Look around first" pressed in the app) |
| 02-workspace-made.png | a workspace made through the bundle's app → its daemon: "MyGo Release Check" |
| 03-terminal-typed.png | a Shell card opened in full, typed into: `echo hello-from-mygo` → `hello-from-mygo` |

The screenshots are the window's own (`Window.CapturePage`, `-sandbox`'s SIGUSR1 hook),
because the trial app has no Screen Recording grant of its own. `scripts/check-mygo-bundle.mjs`
checks what the bundle holds: `MacOS/Cookrew` is the Go app (no Electron framework linked),
`MacOS/cookrewd` is Electron for the daemon's Node, `app.asar` has `out/daemon/index.js`,
`NSPrincipalClass` is `NSApplication`.
