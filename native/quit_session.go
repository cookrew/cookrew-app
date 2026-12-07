//go:build !js

package main

import "time"

// THE SESSION END'S QUIT (W4): a logout or a shutdown is the app's quit like
// any other, and it has to be as clean as ⌘Q — quitsWithTheDaemon's normal
// exit, not a crash report at the next start.
//
// But the OS ends the process as soon as WM_ENDSESSION returns (MyGo's
// OnBeforeQuit, events.go · QuitEvent.SessionEnding), so what must survive the
// process goes first: the normal-exit mark, then the daemon's stop, its drain
// bounded to a few seconds — Windows counts a slow app as one that blocks the
// shutdown, and after the bound there is nothing left to wait for.

// sessionDrain is how long a session end waits for the daemon: long enough for
// its own drain (it stops its agents and shells), short enough to stay inside
// Windows' patience.
const sessionDrain = 3 * time.Second

// quitOnSessionEnd marks this run a normal quit and stops the daemon, in that
// order. Both may be nil (a test, or an app with no daemon).
func quitOnSessionEnd(mark func(), drain func(time.Duration)) {
	quitting.Store(true)
	crashStopping()
	if mark != nil {
		mark()
	}
	if drain != nil {
		drain(sessionDrain)
	}
}
