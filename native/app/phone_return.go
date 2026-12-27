package app

import "time"

// THE PHONE APP SEEN AGAIN. While the app was out of sight the phone may have slept, and the
// connections to the relay with it: nobody closed them and nobody answers on them (core/console ·
// lines.go). The app cannot ask which: Go's own clock stands still while a phone sleeps, so a
// silence it measures says nothing of how long the far end heard nothing. So it goes by the wall's
// clock: away for longer than phoneGoneAfter, it leaves the connections it held and asks its
// sessions' answers again on new ones (Relay.Renew). A line that was fine pays one connection and
// one long answer; a glance at another app pays nothing.

// phoneGoneAfter: shorter than this away, the connections are taken to be as they were.
const phoneGoneAfter = 30 * time.Second

// PhoneLeft is the app leaving the screen, on an iPhone as on Android; PhoneReturned its coming back.
func (a *ConsoleApp) PhoneLeft() { a.phoneLeft.Store(liveWall().UnixNano()) }

func (a *ConsoleApp) PhoneReturned() {
	left := a.phoneLeft.Swap(0)
	if left == 0 || a.C == nil || a.C.Relay == nil {
		return // never seen leaving: the app's start
	}
	if phoneGone(time.Unix(0, left), liveWall()) {
		go a.C.Relay.Renew()
	}
}

// phoneGone says the app was away long enough to doubt its connections; a clock set back between
// the two says nothing, and is taken as long.
func phoneGone(left, back time.Time) bool {
	away := back.Sub(left)
	return away < 0 || away > phoneGoneAfter
}
