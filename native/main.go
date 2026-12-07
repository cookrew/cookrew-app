// Command native is Cookrew's UI on MyGo: the desktop app (macOS, Windows,
// Linux) and, compiled to WebAssembly, the console (console.cookrew.dev).
// One view tree; connect_desktop.go and connect_web.go decide where its data
// comes from. See README.md.
//
//	go tool mygo dev                      # desktop, live reload
//	go tool mygo dev -web                 # console in a browser
//	go test ./...                         # views without a window
package main

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"runtime"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

func main() {
	// A panic main sees is written as a report before it goes on (crash_desktop.go).
	defer crashRecover()
	// A browser's page follows the system's appearance; the desktop's window is paper (main.tsx · applyColorScheme).
	// A phone's page (no console) reloads for its machine's newer build (machine-session.ts).
	store := &app.Store{SchemeAuto: runtime.GOOS == "js", PhonePage: runtime.GOOS == "js"}
	// A browser page wears the skin it kept until its machine says (main.tsx · applyTheme(storedTheme())).
	if store.PhonePage {
		store.KeptSkin, store.KeepSkin = app.PageKeptSkin(), app.KeepPageSkin
	}
	// A signed desktop bundle installs its own updates (core/update); the restart quits after the swap.
	if u := shellUpdater(); u != nil {
		store.Updater, store.Quit = u, func() { mygo.App.Quit() }
	}
	// The trial hooks (a -sandbox run) seal and open through the app's own key.
	store.Sealer = shellSealer()
	ctx, cancel := context.WithCancel(context.Background())
	if !oneInstance() {
		return // another Cookrew has the launch, its command line, and its link
	}
	src, stop, err := connect(ctx)
	// The app's own files (window-state.json, shell-prefs.json): prefsDir says where.
	if dir, err := prefsDir(); err == nil {
		mygo.App.SetPath(mygo.PathUserData, dir)
	}
	shell := consoleShell()
	mygo.App.WhenReady(func() {
		content := ui.View(store.View)
		if shell != nil {
			content = ui.View(shell.View)
		}
		// Only Glass draws through the window's material; POI (and every other skin) gets a window with
		// none, so no wall or blur can show through it. The skin kept on disk decides at launch.
		// Liquid Glass (owner 12-07): the window's material is the system's glass on macOS 26
		// (NSGlassEffectView, which lenses the desktop and the windows behind), and the nearest
		// vibrancy before it. Glass's panes are their own system glass on top of it (skin_glass.go).
		material := mygo.VibrancyNone
		if app.SkinIsGlass(app.StoredSkin()) {
			material = mygo.VibrancyGlass
		}
		win := mygo.NewWindow(mygo.WindowOptions{
			Title:     "Cookrew",
			Width:     1180,
			Height:    760,
			MinWidth:  720,
			MinHeight: 460,
			StateKey:  "main",
			Content:   content,
			Hidden:    shellHidden(),
			// The Glass theme draws no background of its own and lets the
			// system's material show the desktop behind it (skin_vi.go).
			Transparent: true,
			Vibrancy:    material,
		})
		// A skin picked while the app runs turns the material on (Glass) or off (every other), so POI
		// stays opaque for its whole life.
		setMaterial := func(id string) {
			if app.SkinIsGlass(id) {
				win.SetVibrancy(mygo.VibrancyGlass)
			} else {
				win.SetVibrancy(mygo.VibrancyNone)
			}
		}
		store.OnSkin = setMaterial
		if store.Skin != "" {
			setMaterial(store.Skin)
		}
		sandboxHooks(win, store.Drive)
		// The release smoke's question, when launched with --remote-debugging-port (debug_state.go).
		startDebug(win, store)
		if shell != nil {
			// The console: the account's machines, and each machine through the relay (console-main.tsx).
			win.Update(func() { shell.Run(ctx, func(fn func()) { win.Update(fn) }) })
			return
		}
		if err != nil {
			win.Update(func() { store.Err = err.Error() })
			return
		}
		// The desktop shell's own listeners (core/shell): focus, notification clicks, links, power.
		attachDesk(win, store)
		win.Update(func() {
			// The ⋯ menu's own switches (sounds, agent light, the old-login LATER) are this
			// device's, kept where the app keeps its own state.
			if dir, err := prefsDir(); err == nil {
				store.KeepShellPrefsAt(filepath.Join(dir, "shell-prefs.json"))
			}
			if runtime.GOOS != "js" {
				store.PickWorkspaceFolder = func() (string, error) {
					paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: win, Title: "Choose a folder", Directory: true, CreateDirectories: true})
					if err != nil || len(paths) == 0 {
						return "", err
					}
					return paths[0], nil
				}
				store.PickFiles = func() ([]string, error) {
					return mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: win, Title: "Attach files", Multiple: true})
				}
			}
		})
		store.Run(ctx, src, func(fn func()) { win.Update(fn) })
		// Last run's crash, or the daemon's death now: the person is asked (app/crash_sheet.go).
		if r := crashReports(); r != nil {
			win.Update(func() {
				store.Crashes = r
				store.CheckCrashes()
			})
			onCrashFound(func() { win.Update(store.CheckCrashes) })
		}
		// An installed phone app in full screen draws under the notch (fullscreen.ts · startInstalledCover).
		if store.PhonePage {
			app.CoverInstalledApp()
		}
		store.WatchBuildReload()
		// The phone's black box: its vitals to its machine every 3 s (phone-beacon.ts).
		store.RunBeacon(ctx, app.PageVitals)
	})
	runErr := mygo.App.Run()
	cancel()
	if stop != nil {
		stop()
	}
	// The daemon quit on its own (or for a restart): said at the next launch, and restarted if it said so.
	if daemonGone() {
		if daemonBridge != nil && daemonBridge.Relaunching() {
			relaunch(runBundle())
		} else {
			log.Print("cookrew: the daemon stopped; start Cookrew again")
		}
	}
	if runErr != nil {
		log.Fatal(runErr)
	}
	// A normal quit: nothing to report next time.
	crashDisarm()
}

// shellHidden: a QA run's window is made without being shown (COOKREW_SHELL_HIDDEN=1),
// as the Electron shell's is (src/main/shell/index.ts · show). Nothing else changes:
// the window is there, draws and answers /debug/state; Focus (a second launch, a
// link, a notification's click) still brings it to the front.
func shellHidden() bool { return os.Getenv("COOKREW_SHELL_HIDDEN") == "1" }
