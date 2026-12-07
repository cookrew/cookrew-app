//go:build js

package main

import (
	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
)

// attachDesk: a browser page has no tray, notifications or links; its machine tells it what changed.
func attachDesk(*mygo.Window, *app.Store) {}

// attachDeskWindow and attachDeskGlobal: a page has no desktop shell to bind.
func attachDeskWindow(*mygo.Window, *app.Store) {}
func attachDeskGlobal(*app.Store)               {}

// cookrewMenu: a page has no menu bar.
func cookrewMenu(func()) *mygo.Menu { return nil }

// oneInstance: a page is one of many.
func oneInstance() bool { return true }

// daemonGone: a page's machine is not a daemon of its own.
func daemonGone() bool { return false }

// relaunch: handled by the phone's app.
func relaunch(string) {}
