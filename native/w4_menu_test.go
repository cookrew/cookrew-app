//go:build !js

package main

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/app"

	"github.com/egoist/mygo"
)

// W4: WINDOWS HAS NO MENU BAR (docs/menus.md), so the app's menu is the popup
// under the Co (app_menu.go). Everything the Mac's menu bar has is in it or in
// the window where Windows keeps it, and nothing of it takes a key from a
// terminal: no Window menu, whose Close role would take Ctrl+W, and no View
// Reload (Ctrl+R). The one key the app registers is W3's Ctrl+Shift+W.
func TestWindowsMenu(t *testing.T) {
	m := menuFor("windows", nil, nil)
	if m == nil {
		t.Fatal("no menu")
	}
	var close, exit, about, full bool
	roles := map[mygo.MenuRole]int{}
	var walk func(items []*mygo.MenuItem)
	walk = func(items []*mygo.MenuItem) {
		for _, it := range items {
			if it.Role != "" {
				roles[it.Role]++
				if it.Role == mygo.RoleWindowMenu || it.Role == mygo.RoleReload || it.Role == mygo.RoleForceReload ||
					it.Role == mygo.RoleZoomIn || it.Role == mygo.RoleZoomOut || it.Role == mygo.RoleResetZoom ||
					it.Role == mygo.RoleMinimize || it.Role == mygo.RoleClose {
					t.Errorf("the Windows menu carries %q, which takes a terminal's key or is the window's", it.Role)
				}
			}
			switch it.Label {
			case "Close Card":
				close = it.Accelerator == "Ctrl+Shift+W" && it.ToolTip == "Ctrl+Shift+W"
			case "Exit":
				exit = true
			case "About " + app.ProductName:
				about = true
			case "Full Screen":
				full = it.ToolTip == "F11"
			}
			walk(it.Submenu)
		}
	}
	walk(m.Items())
	if !close {
		t.Error("Close Card is not Ctrl+Shift+W (w3_keys.go · ShortcutCloseTopmost)")
	}
	if !exit || !about || !full {
		t.Errorf("menu lacks Exit, About or Full Screen: %v %v %v", exit, about, full)
	}
	// The Mac's Edit menu, still there.
	for _, role := range []mygo.MenuRole{mygo.RoleUndo, mygo.RoleRedo, mygo.RoleCut, mygo.RoleCopy, mygo.RolePaste, mygo.RoleSelectAll} {
		if roles[role] == 0 {
			t.Errorf("no %q item", role)
		}
	}
}
