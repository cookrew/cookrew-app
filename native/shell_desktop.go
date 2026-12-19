//go:build !js

package main

import (
	"log"
	"os"
	"runtime"
	"sync"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/cookrew/cookrew-app/native/core/update"
	"github.com/egoist/mygo"
)

// nShell is the native app's side of the daemon's $shell:* services
// (core/shell): notifications, the menu bar item, focus, relaunch. It waits
// for the app to be ready (connect runs before MyGo's window exists), and
// does everything on the app's own thread.
type nShell struct {
	mu      sync.Mutex
	ready   bool
	win     *mygo.Window
	pending []func(*mygo.Window)
	tray    *mygo.Tray
	trayMu  sync.Mutex
	notes   map[string]func() // shown notifications' clicks, by id (App.OnNotificationClick, once)
	shown   p1ShownNotes      // the notifications still shown, to take back (p1_notes.go)
}

var deskShell = &nShell{}

// attach is called once the window exists: what came before runs now.
func (n *nShell) attach(w *mygo.Window) {
	n.mu.Lock()
	n.win, n.ready = w, true
	queued := n.pending
	n.pending = nil
	n.mu.Unlock()
	for _, fn := range queued {
		fn(w)
	}
}

func (n *nShell) onWindow(fn func(*mygo.Window)) {
	n.mu.Lock()
	if n.ready {
		w := n.win
		n.mu.Unlock()
		fn(w)
		return
	}
	n.pending = append(n.pending, fn)
	n.mu.Unlock()
}

// shownNote is what Notify holds of the system's notification (a *mygo.Notification).
type shownNote interface {
	Show() error
	Close()
	OnClick(fn func()) (off func())
}

// newShownNote makes the system's notification; the tests put a stand-in here.
var newShownNote = func(note shell.Note) shownNote {
	return mygo.NewNotification(mygo.NotificationOptions{ID: note.ID, Title: note.Title, Body: note.Body, Silent: note.Silent})
}

// Notify shows a desktop notification; clicked and failed go back to the daemon.
func (n *nShell) Notify(note shell.Note, clicked func(), failed func(why string)) {
	n.onWindow(func(*mygo.Window) {
		shown := newShownNote(note)
		// Its click comes back once, through notificationClicked (App.OnNotificationClick,
		// which MyGo fires after the notification's own OnClick listeners): a listener on
		// the notification too had the daemon hear every click twice.
		n.trayMu.Lock()
		if n.notes == nil {
			n.notes = map[string]func(){}
		}
		n.notes[note.ID] = clicked
		n.shown.keep(note.ID, shown)
		n.trayMu.Unlock()
		if err := shown.Show(); err != nil {
			n.trayMu.Lock()
			n.shown.forget(note.ID)
			n.trayMu.Unlock()
			failed(err.Error())
		}
	})
}

// notificationClicked is the app's one click listener: a notification of the daemon's opens what it says.
func (n *nShell) notificationClicked(id string) {
	n.trayMu.Lock()
	click := n.notes[id]
	delete(n.notes, id)
	n.shown.forget(id)
	n.trayMu.Unlock()
	if click != nil {
		click()
	}
}

// CloseNotification takes one back (Notification.close): out of Notification
// Center too. Main closes every shown one as the window comes to the front
// (notifier.ts · clear on focus), so what was seen in the app does not wait there.
func (n *nShell) CloseNotification(id string) {
	n.trayMu.Lock()
	defer n.trayMu.Unlock()
	n.shown.close(id)
}

// SetTray shows the menu bar item (remote-tray.ts), or removes it (nil).
func (n *nShell) SetTray(t *shell.Tray) {
	n.trayMu.Lock()
	defer n.trayMu.Unlock()
	if t == nil {
		if n.tray != nil {
			n.tray.Destroy()
			n.tray = nil
		}
		return
	}
	var items []*mygo.MenuItem
	for i, row := range t.Rows {
		if row.Separator {
			items = append(items, mygo.Separator())
			continue
		}
		item := &mygo.MenuItem{Label: row.Label, Disabled: !row.Enabled}
		if row.Enabled {
			i := i
			item.Click = func(*mygo.MenuItem, *mygo.Window) { t.Choose(i) }
		}
		items = append(items, item)
	}
	menu := mygo.NewMenu(items)
	if n.tray == nil {
		tray, err := mygo.NewTray(mygo.TrayOptions{ID: "remote", Menu: menu})
		if err != nil {
			log.Printf("cookrew: no menu bar item for remote control: %v", err)
			return
		}
		n.tray = tray
		// Windows shows no title in the notification area and draws nothing
		// without an icon (W4): the Co in the taskbar's own tone, at the
		// display's DPI, and a left click that opens the same menu (MyGo's
		// left click is the handler's; its right click opens the menu).
		if icon := trayIcon(); icon != nil {
			tray.OnClick(tray.PopUpMenu)
			if err := tray.SetIcon(icon, true); err != nil {
				log.Printf("cookrew: no tray icon: %v", err)
			}
			mygo.Screen.OnDisplaysChanged(func() {
				if icon := trayIcon(); icon != nil {
					_ = tray.SetIcon(icon, true)
				}
			})
		}
	}
	n.tray.SetTitle(t.Title)
	n.tray.SetToolTip(t.ToolTip)
	n.tray.SetMenu(menu)
}

// Focus brings the window to the front (a click's notification, a second launch, a link).
func (n *nShell) Focus() {
	n.onWindow(func(w *mygo.Window) {
		w.Show()
		w.Restore()
		w.Focus()
	})
}

// relaunch asks the app to open again once this process has exited (the
// daemon's app.relaunch: after a restart to turn on Screen Recording).
func relaunch(bundle string) {
	crashNote("relaunch", nil)
	if bundle == "" {
		if exe, err := os.Executable(); err == nil {
			bundle = update.BundleOf(exe)
		}
	}
	if bundle == "" {
		log.Print("cookrew: cannot relaunch: not run from a bundle")
		return
	}
	if err := update.RelaunchAfter(os.Getpid(), bundle, ""); err != nil {
		log.Printf("cookrew: cannot relaunch: %v", err)
	}
}

// attachDesk is the desktop shell's listeners, once the window exists: the
// window's focus, notification clicks, cookrew:// links, power, a second
// launch, and a daemon that went (main's own listeners in the Electron app).
func attachDesk(w *mygo.Window, store *app.Store) {
	attachDeskGlobal(store)
	attachDeskWindow(w, store)
}

// attachDeskWindow binds one window: its shell, menu, daemon watch and focus. A window rebuilt
// for the other kind of skin (POI opaque, Glass clear) takes this again; the globals below run once.
func attachDeskWindow(w *mygo.Window, store *app.Store) {
	deskShell.attach(w)
	// The bar's caption buttons and menus, this window's (win_window_windows.go; nil off
	// Windows): a window rebuilt for the other kind of skin gets its own.
	if c := newWindowChrome(w, store); c != nil {
		w.Update(func() { store.WinChrome = c })
	}
	// An artifact's true full screen takes the window's own with it (app/art_full.go); leaving the
	// window's (the green button, ⌃⌘F) leaves the artifact's.
	full := &app.WindowFull{Set: func(on bool) { go w.SetFullScreen(on) }}
	w.Update(func() { store.WinFull = full })
	w.OnEnterFullScreen(func() { w.Update(func() { store.WindowFullChanged(true) }) })
	w.OnLeaveFullScreen(func() { w.Update(func() { store.WindowFullChanged(false) }) })
	// A second launch is heard once, where the lock is taken (connect_desktop.go · oneInstance).
	w.OnFocus(func() {
		if daemonBridge != nil {
			daemonBridge.Focused(true)
		}
		// A reply landing in a full view is read only while the window is in front (page-in-view.ts).
		w.Update(func() { store.SetWindowFocused(true) })
	})
	w.OnBlur(func() {
		if daemonBridge != nil {
			daemonBridge.Focused(false)
		}
		w.Update(func() { store.SetWindowFocused(false) })
	})
}

// attachDeskGlobal is the app's once-only listeners: notifications, links, power.
func attachDeskGlobal(store *app.Store) {
	// Anything that outlives a window asks the shell which window is current now: a skin switch
	// between opaque and clear opens a new one (main.go).
	current := func(fn func()) { deskShell.onWindow(func(w *mygo.Window) { w.Update(fn) }) }
	// ⌘W is the app's, not a window's: the topmost card closes (App.tsx · cmdWRef).
	// Windows has no menu bar (docs/menus.md), and a native menu there would take Ctrl+W and
	// Ctrl+R from the terminals: its menu is the popup under the Co (win_window_windows.go).
	if runtime.GOOS != "windows" {
		setMenuHook(cookrewMenu(func() { current(func() { store.CmdW() }) }))
	}
	// And the daemon going while the app runs: said in the current window (B2).
	if deskDaemon != nil {
		watchDaemon(deskDaemon, current, store)
	}
	notifyHook(deskShell.notificationClicked)
	linksHook(store)
}

// The app's hooks, kept in variables so a test can count what startup registers (desk_globals_test.go).
var (
	setMenuHook        = mygo.App.SetMenu
	notifyHook         = mygo.App.OnNotificationClick
	openURLHook        = mygo.App.OnOpenURL
	registerSchemeHook = mygo.App.RegisterURLScheme
	suspendHook        = mygo.Power.OnSuspend
	resumeHook         = mygo.Power.OnResume
	lockScreenHook     = mygo.Power.OnLockScreen
	unlockHook         = mygo.Power.OnUnlockScreen
	bundleOf           = installedApp
	schemeClaims       = claimsURLSchemes
	sideOf             = sideBundle
	linksHook          = attachDeskGlobalLinks
)

// attachDeskGlobalLinks registers cookrew:// links and the four power events: app-wide, once.
func attachDeskGlobalLinks(store *app.Store) {
	// cookrew:// links: this app for the scheme (app.setAsDefaultProtocolClient), and the links it opens with.
	if bundle := bundleOf(); bundle != "" {
		if schemeClaims(bundle, *baseFlag, sideOf()) {
			for _, scheme := range urlSchemes {
				if err := registerSchemeHook(scheme); err != nil {
					log.Printf("cookrew: could not take %s://: %v", scheme, err)
				}
			}
		}
		// A link handed to this copy by name (open -a) is still heard, claimed or not.
		openURLHook(func(link string) {
			crashNote("open_url", map[string]any{"scheme": linkScheme(link)})
			// cookrew-machine://<id> is the app's own (machine_url.go): it goes into
			// that machine. cookrew:// is the account's, and the daemon knows its shapes.
			mine := false
			deskShell.onWindow(func(w *mygo.Window) { w.Update(func() { mine = store.OpenURL(link) }) })
			if mine {
				deskShell.Focus()
				return
			}
			if daemonBridge != nil {
				daemonBridge.OpenURL(link)
				daemonBridge.Focused(true)
			}
			deskShell.Focus()
		})
		// The link this launch was started with (Windows passes it as an argument)
		// reaches OnOpenURL too: MyGo hands it over once the app is ready.
	} else if link := launchLink(os.Args[1:]); link != "" && daemonBridge != nil {
		// A checkout's run hears no links from MyGo: the one it was started with goes to
		// main, as Electron's did (main pushes deepLinkInArgv(process.argv)).
		daemonBridge.OpenURL(link)
	}
	suspendHook(func() { power("suspend") })
	resumeHook(func() { power("resume") })
	lockScreenHook(func() { power("lock-screen") })
	unlockHook(func() { power("unlock-screen") })
}

func power(event string) {
	crashNote("power", map[string]any{"state": event})
	if daemonBridge != nil {
		daemonBridge.Power(event)
	}
}

// Message puts a question to the person in the app's own dialog
// (dialog.showMessageBox): the restart that stops agents, a payment over its
// limit. It blocks the ask's goroutine until they answer, never the app.
func (n *nShell) Message(m shell.Message) (int, error) {
	buttons := m.Buttons
	if len(buttons) == 0 {
		buttons = []string{"OK"}
	}
	kind := mygo.MessageInfo
	if m.Question {
		kind = mygo.MessageQuestion
	}
	// Not onWindow: the dialog runs its own loop, and queuing it to the thread
	// that draws would wait on itself.
	answer, err := mygo.Dialog.Message(mygo.MessageOptions{
		Type:          kind,
		Title:         m.Title,
		Message:       m.Text,
		Detail:        m.Detail,
		Buttons:       buttons,
		DefaultButton: m.Default,
		CancelButton:  m.Cancel,
	})
	if err != nil {
		return -1, err
	}
	return answer.Button, nil
}

// SecretsAvailable, Seal and Unseal are the app's keychain key and AES-GCM
// (shell_secrets.go): the daemon keeps files, the app keeps the key.
func (n *nShell) SecretsAvailable() bool { return appSealer.Available() }

func (n *nShell) Seal(plain string) (string, error) { return appSealer.Seal(plain) }

func (n *nShell) Unseal(sealed string) (string, error) { return appSealer.Unseal(sealed) }

// cookrewMenu is the app menu, with ONE change from MyGo's default: Close (⌘W)
// closes the frontmost card instead of the window (App.tsx · cmdWRef). ⌘Q, Edit,
// View and Window are the default roles.
func cookrewMenu(closeTopmost func()) *mygo.Menu {
	return mygo.NewMenu([]*mygo.MenuItem{
		{Role: mygo.RoleAppMenu},
		{Role: mygo.RoleFileMenu, Submenu: []*mygo.MenuItem{
			{Label: "Close", Accelerator: "CmdOrCtrl+W", Click: func(*mygo.MenuItem, *mygo.Window) { closeTopmost() }},
		}},
		{Role: mygo.RoleEditMenu},
		{Role: mygo.RoleViewMenu},
		{Role: mygo.RoleWindowMenu},
	})
}
