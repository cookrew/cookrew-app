//go:build js

package main

import (
	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
)

// attachDeskWindow and attachDeskGlobal: a page has no window, tray,
// notifications or links to bind; its machine tells it what changed. Its full
// screen is the browser's, which an artifact's full screen takes (app/art_full.go),
// and its artifact panes are kept in the page's own storage (app/pane_kept.go).
func attachDeskWindow(w *mygo.Window, store *app.Store) {
	full := app.PageOwnWindowFull(store, func(fn func()) { w.Update(fn) })
	w.Update(func() {
		store.KeepPanesIn(browserStorage("localStorage"), "")
		store.WinFull = full
	})
}
func attachDeskGlobal(*app.Store) {}

// cookrewMenu: a page has no menu bar.
func cookrewMenu(_, _ func()) *mygo.Menu { return nil }

// oneInstance: a page is one of many.
func oneInstance() bool { return true }

// daemonGone: a page's machine is not a daemon of its own.
func daemonGone() bool { return false }

// relaunch: handled by the phone's app.
func relaunch(string) {}
