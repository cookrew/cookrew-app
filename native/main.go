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
	"sync"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// pagePickFiles is a browser page's paperclip (console_pick_js.go); nil where the window has a dialog.
var pagePickFiles func(context.Context) ([]app.PickedFile, error)

// appQuit is how the view quits the app; a browser's page has no app to quit.
func appQuit(goos string) func() {
	if goos == "js" {
		return nil
	}
	return func() { mygo.App.Quit() }
}

func main() {
	// A panic main sees is written as a report before it goes on (crash_desktop.go).
	defer crashRecover()
	// The app in the person's hands (app/session.go): what this window, or this page, gives the
	// machine it stands on and every machine entered from it.
	// A browser's page follows the system's appearance; the desktop's window is paper (main.tsx · applyColorScheme).
	host := &app.Host{SchemeAuto: runtime.GOOS == "js"}
	door := app.Door{Kind: app.DoorOwn}
	if runtime.GOOS == "js" {
		// A phone's page (no console) is its machine's own: it reloads for the machine's newer
		// build (machine-session.ts), and wears the skin it kept until the machine says
		// (main.tsx · applyTheme(storedTheme())).
		door.Kind = app.DoorPage
		host.Skin, host.KeepSkin = app.PageKeptSkin, app.KeepPageSkin
	} else {
		// What the desktop is told of another machine to unlock it lasts this run only, in memory.
		held := app.NewRunMemory()
		host.RunKept, host.KeptOfMachines = held, held
	}
	// A browser's paperclip is its own file picker (console_pick_js.go).
	if pagePickFiles != nil {
		host.PickToSend = pagePickFiles
	}
	store := &app.Store{}
	// Wired now for what its first frames wear, and again once the window's parts are there.
	host.Wire(store, door)
	// The stopped sheet's one button, on every desktop: set beside the updater, which only the
	// Mac has, it did nothing on Windows and Linux (owner 12-25).
	store.Quit = appQuit(runtime.GOOS)
	// A signed desktop bundle installs its own updates (core/update); the restart quits after the swap.
	if u := shellUpdater(); u != nil {
		store.Updater = u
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
		// What lasts past a run, as a dismissed failed sandbox (app/sandbox_dismiss.go).
		host.Kept = &fileKV{file: filepath.Join(dir, "kept.json")}
		host.Wire(store, door)
	}
	shell := consoleShell()
	mygo.App.WhenReady(func() {
		content := ui.View(store.View)
		if shell != nil {
			content = ui.View(shell.View)
		}
		// Only Glass draws through the window's material, and MyGo can only make a window
		// transparent when it is created: its Transparent drops any background colour, and a
		// material on an opaque window shows nothing. So the desktop's window is made opaque for
		// every other skin (its own paper under the content, day and night by light-dark) and clear
		// for Glass; a switch between the two kinds opens the new window and closes the old one,
		// the store keeping the crew. The skin kept on disk decides at launch.
		var win *mygo.Window
		var winMu sync.Mutex
		getWin := func() *mygo.Window { winMu.Lock(); defer winMu.Unlock(); return win }
		setWin := func(w *mygo.Window) { winMu.Lock(); win = w; winMu.Unlock() }
		desktopClear := false
		openDesktop := func(id string) *mygo.Window {
			l := app.WindowLookFor(id)
			clear := l.Material
			o := mygo.WindowOptions{
				Title: app.ProductName, Width: 1180, Height: 760, MinWidth: 720, MinHeight: 460,
				StateKey: "main", Content: content, Hidden: shellHidden(),
				Transparent: clear, BackgroundColor: l.Background, Vibrancy: mygo.VibrancyNone,
			}
			if sandboxPhoneViewport() {
				o.Width, o.Height, o.MinWidth, o.MinHeight = 390, 844, 390, 460
				o.StateKey = "sandbox-phone"
			}
			// The bar is the window's title bar (win_window_*.go): no title line above it.
			windowShape(&o)
			w := mygo.NewWindow(o)
			if clear {
				w.SetVibrancy(mygo.VibrancyGlass) // Liquid Glass (owner 12-07): the system's own on macOS 26
			}
			desktopClear = clear
			return w
		}
		if shell == nil {
			setWin(openDesktop(app.StoredSkin()))
		} else {
			setWin(mygo.NewWindow(mygo.WindowOptions{
				Title: app.ProductName, Width: 1180, Height: 760, MinWidth: 720, MinHeight: 460,
				StateKey: "main", Content: content, Hidden: shellHidden(),
			}))
		}
		// A skin picked while the app runs: the same kind of window keeps its material and colour
		// in step; the other kind is a new window, so POI is never clear and Glass is never opaque.
		// The desktop's web views (set below, on the UI thread, once the daemon is up).
		var nativeNow app.NativePages
		store.OnSkin = func(id string) {
			if shell != nil {
				return // a page's window: the skin is the page's drawing
			}
			l := app.WindowLookFor(id)
			getWin().Update(func() {
				if l.Material != desktopClear {
					old := getWin()
					// The cards' web views live in the old window: let go of them (their logins
					// handed back) before it closes (native_pages_desktop.go · WindowReplaced).
					if r, ok := nativeNow.(interface{ WindowReplaced() }); ok {
						r.WindowReplaced()
					}
					setWin(openDesktop(id))
					attachDeskWindow(getWin(), store)
					old.Close()
					return
				}
				w := getWin()
				w.SetVibrancy(mygo.VibrancyNone)
				if l.Material {
					w.SetVibrancy(mygo.VibrancyGlass) // Liquid Glass
				}
				if err := w.SetBackgroundColor(l.Background); err != nil {
					log.Printf("cookrew: the window's background: %v", err)
				}
			})
		}
		// A trial build's signals ask the shell for the current window (a skin switch opens a new one).
		sandboxHooks(getWin, store.Drive)
		// The release smoke's question, when launched with --remote-debugging-port (debug_state.go).
		startDebug(getWin, store)
		if shell != nil {
			// The console: the account's machines, and each machine through the relay (console-main.tsx).
			// On a phone its cards' real pages open in the phone's web view (native_pages_phone.go).
			native := nativePages(ctx, getWin)
			getWin().Update(func() {
				shell.Native = native
				shell.Run(ctx, func(fn func()) { getWin().Update(fn) })
			})
			return
		}
		if err != nil {
			getWin().Update(func() { store.Err = err.Error() })
			return
		}
		// The desk's own listeners wait for a daemon that came up, as they always did (a failed
		// startup shows its error and binds nothing).
		attachDeskWindow(getWin(), store)
		attachDeskGlobal(store)
		// The session end's normal-exit mark (win_window_windows.go; nothing off Windows).
		watchSessionEnd()
		// A browser card of this machine shows in the system's web view (app/native_page.go),
		// made in whichever window is the desktop's now: a skin switch can replace it.
		native := nativePages(ctx, getWin)
		// Which cards its web views hold, so the agents' page verbs come to them (app/native_drive.go).
		if drv, ok := src.(source.NativeDriver); ok && native != nil {
			go app.ReportNativeHolds(ctx, native, drv)
		}
		getWin().Update(func() {
			host.Native, nativeNow = native, native
			// The ⋯ menu's own switches (sounds, agent light, the old-login LATER) are this
			// device's, kept where the app keeps its own state.
			if dir, err := prefsDir(); err == nil {
				store.KeepShellPrefsAt(filepath.Join(dir, "shell-prefs.json"))
			}
			if runtime.GOOS != "js" {
				host.PickFolder = func() (string, error) {
					paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: getWin(), Title: "Choose a folder", Directory: true, CreateDirectories: true})
					if err != nil || len(paths) == 0 {
						return "", err
					}
					return paths[0], nil
				}
				host.PickFiles = func() ([]string, error) {
					return mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: getWin(), Title: "Attach files", Multiple: true})
				}
			}
			host.Wire(store, door)
		})
		store.Run(ctx, src, func(fn func()) { getWin().Update(fn) })
		// Last run's crash, or the daemon's death now: the person is asked (app/crash_sheet.go).
		if r := crashReports(); r != nil {
			getWin().Update(func() {
				store.Crashes = r
				store.CheckCrashes()
			})
			onCrashFound(func() { getWin().Update(store.CheckCrashes) })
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
