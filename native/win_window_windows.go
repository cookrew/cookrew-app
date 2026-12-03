//go:build windows

package main

import (
	"embed"
	_ "embed"
	"fmt"
	"log"
	"runtime"
	"syscall"
	"unsafe"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
)

// THE WINDOW ON WINDOWS (W4, native/WINDOWS-W4.md).
//
// The Electron build's window is frameless there (titleBarStyle
// 'hiddenInset'), so this one keeps that shape: a hidden title bar, no
// caption of the system's, and the bar at the top is the window's title bar.
// The three buttons are the view's own (app/p7_win_caption.go), which is what
// gives them accessible names and Windows 11's snap layouts, and the app's
// menu is a popup under the Co: MyGo has no menu bar on Windows, and a native
// one would take Ctrl+W and Ctrl+R from the terminals (WINDOWS-W4.md).

//go:embed win/icon.png
var winIcon []byte

// The tray's icons, one per DPI the notification area asks for: a template
// image, so the taskbar draws it white on a dark bar and black on a light one.
//
//go:embed win/tray16.png win/tray24.png win/tray32.png win/tray48.png
var trayIcons embed.FS

// trayIcon is the notification area's icon at this display's scale.
func trayIcon() []byte {
	want := 16
	if d := mygo.Screen.PrimaryDisplay(); d.ScaleFactor > 0 {
		want = int(16*d.ScaleFactor + 0.5)
	}
	size := 16
	for _, n := range []int{16, 24, 32, 48} {
		if n <= want {
			size = n
		}
	}
	b, err := trayIcons.ReadFile(fmt.Sprintf("win/tray%d.png", size))
	if err != nil {
		return nil
	}
	return b
}

// windowShape makes the bar the window's title bar.
func windowShape(o *mygo.WindowOptions) {
	o.TitleBarStyle = mygo.TitleBarHidden
	// The bar's height without its rule: the buttons fill it, and the rule
	// shows under them.
	o.TitleBarHeight = app.HeaderH - 1
	// The buttons are the view's (app/p7_win_caption.go): hidden here, the
	// system's would double them.
	o.HideWindowButtons = true
}

// newWindowChrome wires the bar's buttons and menus to the window. nil where
// the window has a title bar of its own.
func newWindowChrome(win *mygo.Window, store *app.Store) *app.WinChrome {
	// The window's own icon: the taskbar, Alt-Tab and the title bar's menu.
	if err := win.SetIcon(winIcon); err != nil {
		log.Printf("cookrew: no window icon: %v", err)
	}
	c := &app.WinChrome{
		Minimize:   win.Minimize,
		Maximize:   func() { toggleMaximized(win) },
		Close:      win.Close,
		FullScreen: win.ToggleFullScreen,
		Maximized:  win.IsMaximized,
		// The bar's skin is the window's: its border, its shadow and its
		// system menus turn with it (the dark title bar).
		Dark: func(dark bool) {
			src := mygo.ThemeLight
			if dark {
				src = mygo.ThemeDark
			}
			mygo.RunOnMain(func() { mygo.Theme.SetSource(src) })
		},
	}
	c.Menu = func(x, y float32) { windowsMenu(store, win).PopupAt(win, int(x), int(y)) }
	c.SystemMenu = func(x, y float32) { showSystemMenu(win) }
	// The middle button's glyph follows the window's state, and a full screen
	// has no buttons at all.
	again := func() { win.Update(func() {}) }
	win.OnMaximize(again)
	win.OnUnmaximize(again)
	win.OnEnterFullScreen(func() { c.SetFullScreen(true); again() })
	win.OnLeaveFullScreen(func() { c.SetFullScreen(false); again() })
	return c
}

func toggleMaximized(win *mygo.Window) {
	if win.IsMaximized() {
		win.Unmaximize()
		return
	}
	win.Maximize()
}

// watchSessionEnd is the logout and shutdown path: Windows may end the
// process as soon as WM_ENDSESSION returns, so the normal-exit mark and the
// daemon's drain go before it does (quit_session.go).
func watchSessionEnd() {
	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		if !e.SessionEnding {
			return
		}
		quitOnSessionEnd(crashDisarm, daemonDrained)
	})
}

// ── the window's system menu (a right click on the title bar) ──────────────

var (
	user32                  = syscall.NewLazyDLL("user32.dll")
	procGetSystemMenu       = user32.NewProc("GetSystemMenu")
	procTrackPopupMenu      = user32.NewProc("TrackPopupMenu")
	procSetForegroundWindow = user32.NewProc("SetForegroundWindow")
	procGetCursorPos        = user32.NewProc("GetCursorPos")
	procPostMessageW        = user32.NewProc("PostMessageW")
)

const (
	wmSysCommand   = 0x0112
	wmNull         = 0x0000
	tpmReturnCmd   = 0x0100
	tpmRightButton = 0x0002
)

type point struct{ X, Y int32 }

// showSystemMenu opens the window's system menu at the pointer: what a right
// click on a title bar does, with Move, Size, Minimize, Maximize and Close.
// Choosing one posts it to the window, as the system's own menu does.
func showSystemMenu(win *mygo.Window) {
	hwnd := win.NativeHandle()
	if hwnd == 0 {
		return
	}
	mygo.RunOnMain(func() {
		menu, _, _ := procGetSystemMenu.Call(hwnd, 0)
		if menu == 0 {
			return
		}
		var pt point
		procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
		// The menu needs the window in front to take the click that closes it,
		// and the WM_NULL tells the shell the menu is over (its own rule).
		procSetForegroundWindow.Call(hwnd)
		cmd, _, _ := procTrackPopupMenu.Call(menu, tpmReturnCmd|tpmRightButton, uintptr(pt.X), uintptr(pt.Y), 0, hwnd, 0)
		procPostMessageW.Call(hwnd, wmNull, 0, 0)
		if cmd != 0 {
			procPostMessageW.Call(hwnd, wmSysCommand, cmd, 0)
		}
	})
}
