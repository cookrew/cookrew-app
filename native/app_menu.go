//go:build !js

package main

import (
	"runtime"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
)

// windowsMenu is the app's menu: everything the Mac's menu bar has an entry
// for, where Windows keeps it (WINDOWS-W4.md's table).
//
// What the Mac's menu bar has and Windows has no place for is left out: Hide,
// Hide Others, Show All and Services are the Mac's own (Windows hides a window
// from the taskbar), and Reload, Force Reload and the zooms are the renderer's
// and have no page here. Window > Minimize, Maximize and Close are the
// window's buttons, in the bar. The keys are W3's table (w3_keys.go), shown,
// never decided here: Close card's Ctrl+Shift+W is the only one the app
// registers, and Alt+F4 is Windows' own.
func windowsMenu(store *app.Store, win *mygo.Window) *mygo.Menu {
	return menuFor(runtime.GOOS, store, win)
}

// menuFor is windowsMenu for a system: the keys it shows are that system's
// (W3's table), so a test can read Windows' from a Mac.
func menuFor(goos string, store *app.Store, win *mygo.Window) *mygo.Menu {
	closeTop := func(*mygo.MenuItem, *mygo.Window) { win.Update(func() { store.CmdW() }) }
	return mygo.NewMenu([]*mygo.MenuItem{
		{
			Label:       "New Shell",
			Accelerator: app.ShortcutNewShell.Accelerator(goos),
			ToolTip:     app.ShortcutNewShell.Label(goos),
			Click:       func(*mygo.MenuItem, *mygo.Window) { win.Update(store.NewShell) },
		},
		{
			Label:       "Close Card",
			Accelerator: app.ShortcutCloseTopmost.Accelerator(goos),
			ToolTip:     app.ShortcutCloseTopmost.Label(goos),
			Click:       closeTop,
		},
		mygo.Separator(),
		{Label: "Edit", Submenu: []*mygo.MenuItem{
			{Role: mygo.RoleUndo},
			{Role: mygo.RoleRedo},
			mygo.Separator(),
			{Role: mygo.RoleCut},
			{Role: mygo.RoleCopy},
			{Role: mygo.RolePaste},
			mygo.Separator(),
			{Role: mygo.RoleSelectAll},
		}},
		{Label: "View", Submenu: []*mygo.MenuItem{
			{Label: "Full Screen", ToolTip: app.ShortcutFullScreen.Label(goos), Click: func(*mygo.MenuItem, *mygo.Window) { win.ToggleFullScreen() }},
		}},
		mygo.Separator(),
		{Label: "About " + app.ProductName, Click: func(*mygo.MenuItem, *mygo.Window) { aboutDialog() }},
		mygo.Separator(),
		// The app's quit, as the Mac's ⌘Q: the window closes and with it the
		// daemon, through the same quitsWithTheDaemon (main).
		{Label: "Exit", Click: func(*mygo.MenuItem, *mygo.Window) { mygo.App.Quit() }},
	})
}

func aboutDialog() {
	mygo.Dialog.Message(mygo.MessageOptions{
		Type:    mygo.MessageInfo,
		Title:   "About " + app.ProductName,
		Message: app.ProductName + " " + appVersion(),
		Detail:  "A workspace for people and AI agents to make ideas real.",
	})
}
