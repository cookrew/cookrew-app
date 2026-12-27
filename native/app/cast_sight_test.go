package app

import (
	"slices"
	"testing"
	"time"
)

// sights is what the machine was told of being looked at since the last look.
func (w *screenWorld) sights() (out []bool) {
	w.mac.mu.Lock()
	defer w.mac.mu.Unlock()
	for _, m := range w.mac.sent {
		if m["t"] == "visibility" {
			out = append(out, m["hidden"].(bool))
		}
	}
	w.mac.sent = nil
	return out
}

// On every way in, a page and a screen alike: the machine is told as nobody can see the view, and
// as somebody can again, once each; a line opened meanwhile is told too, and one that is gone is not.
func TestAViewOutOfSightSaysSo(t *testing.T) {
	t.Cleanup(func() { CastsInSight(true) })
	for _, use := range []string{"computer", ""} {
		onEveryScreen(t, use, func(t *testing.T, w *screenWorld) {
			w.tt.Frame()
			told := func(when string, want ...bool) {
				t.Helper()
				w.tt.Frame()
				if got := w.sights(); !slices.Equal(got, want) {
					t.Fatalf("%s the machine was told hidden %v, want %v", when, got, want)
				}
			}
			told("in sight,")
			w.tt.SetWindowHidden(true)
			told("the window covered,", true)
			if !w.v.unseen() {
				t.Fatal("the view waits for pictures it asked not to have")
			}
			CastsInSight(false)
			told("and the app away too,")
			w.tt.SetWindowHidden(false)
			told("the window back, the app still away,")
			CastsInSight(true)
			told("the app back,", false)

			CastsInSight(false)
			told("the app away,", true)
			w.mac.h.OnOpen() // its line dialled again
			time.Sleep(20 * time.Millisecond)
			w.settle()
			told("on a new line,", true)
			w.v.sightGone()
			CastsInSight(true)
			told("on a line that is gone,")
		})
	}
}
