//go:build !windows

package main

import (
	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
)

// A Mac's or a browser page's window has its title bar of its own, or none:
// the bar is not a title bar there, and nothing of W4's is wired (W4 is
// Windows' window, native/WINDOWS-W4.md).

func windowShape(*mygo.WindowOptions) {}

func newWindowChrome(*mygo.Window, *app.Store) *app.WinChrome { return nil }

func watchSessionEnd() {}

// trayIcon is nothing: a Mac's menu bar item shows its title, and a Linux
// tray takes no image yet (W4 is Windows'). The daemon shows none of them
// outside darwin and Windows anyway (remote-tray.ts).
func trayIcon() []byte { return nil }
