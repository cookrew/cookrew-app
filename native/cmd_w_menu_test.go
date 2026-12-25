//go:build !js

package main

import (
	"testing"

	"github.com/egoist/mygo"
)

// The app menu's Close is the app's, with ⌘W, not MyGo's window Close: the top
// card goes, the window stays (App.tsx · cmdWRef, shell_desktop.go · cookrewMenu).
func TestCmdWMenu(t *testing.T) {
	ran := 0
	shells := 0
	menu := cookrewMenu(func() { ran++ }, func() { shells++ })
	if menu == nil {
		t.Fatal("no menu")
	}
	var file *mygo.MenuItem
	roles := map[mygo.MenuRole]bool{}
	for _, it := range menu.Items() {
		roles[it.Role] = true
		if it.Role == mygo.RoleFileMenu {
			file = it
		}
	}
	if file == nil || len(file.Submenu) != 3 {
		t.Fatalf("file menu: %+v", file)
	}
	shellItem, closeItem := file.Submenu[0], file.Submenu[2]
	if shellItem.Label != "New Shell" || shellItem.Accelerator != "CmdOrCtrl+T" {
		t.Fatalf("New Shell: %+v", shellItem)
	}
	shellItem.Click(shellItem, nil)
	if shells != 1 {
		t.Fatalf("New Shell ran %d times", shells)
	}
	if closeItem.Label != "Close" || closeItem.Accelerator != "CmdOrCtrl+W" || closeItem.Role != "" {
		t.Fatalf("Close: %+v", closeItem)
	}
	closeItem.Click(closeItem, nil)
	if ran != 1 {
		t.Fatalf("Close ran %d times", ran)
	}
	// ⌘Q and the rest are still the default roles.
	for _, want := range []mygo.MenuRole{mygo.RoleAppMenu, mygo.RoleFileMenu, mygo.RoleEditMenu, mygo.RoleViewMenu, mygo.RoleWindowMenu} {
		if !roles[want] {
			t.Fatalf("menu lacks %q", want)
		}
	}
}
