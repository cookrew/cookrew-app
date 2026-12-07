//go:build !windows

package main

import (
	"runtime"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
)

// A Mac's window has no title bar of its own: the bar is its title bar, the
// traffic lights inset at its left end, as the Electron build's
// titleBarStyle 'hiddenInset' was (header.go keeps clear of them, and the
// bar drags the window). A browser page's window has none, and Linux keeps
// its own; nothing of W4's is wired there (W4 is Windows' window,
// native/WINDOWS-W4.md).

// macLightsTop is the traffic lights' top edge in the bar: centred in its
// height without its rule (the buttons are 14 tall).
const macLightsTop = (app.HeaderH - 1 - 14) / 2

// windowShape makes the bar the Mac window's title bar.
func windowShape(o *mygo.WindowOptions) {
	if runtime.GOOS != "darwin" {
		return
	}
	o.TitleBarStyle = mygo.TitleBarHidden
	o.TrafficLightPosition = &mygo.Point{X: 18, Y: macLightsTop}
}

func newWindowChrome(*mygo.Window, *app.Store) *app.WinChrome { return nil }

func watchSessionEnd() {}

// trayIcon is nothing: a Mac's menu bar item shows its title, and a Linux
// tray takes no image yet (W4 is Windows'). The daemon shows none of them
// outside darwin and Windows anyway (remote-tray.ts).
func trayIcon() []byte { return nil }
