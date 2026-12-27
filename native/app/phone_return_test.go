package app

import (
	"errors"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// leftLines counts how often the relay's connections were left.
type leftLines struct{ left atomic.Int32 }

func (l *leftLines) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("nothing is asked here")
}
func (l *leftLines) Renew() { l.left.Add(1) }

// Back after a while away the phone app leaves the connections it held to the relay, with the
// system keeping it running out of sight or not (an iPhone has no such service); a glance at
// another app, and the app's start, leave them as they are.
func TestSeenAgainAfterAWhileAwayThePhoneLeavesItsConnections(t *testing.T) {
	for _, service := range []bool{false, true} {
		a, on, _ := phoneUpdateRig(t, &fakePhoneUpdater{})
		lines := &leftLines{}
		on(func() {
			a.C.Relay = &console.Relay{Client: &http.Client{Transport: lines}}
			if service {
				a.PhoneLive = &fakeLive{}
			}
		})
		settled := func(want int32, what string) {
			t.Helper()
			for end := time.Now().Add(2 * time.Second); lines.left.Load() != want && time.Now().Before(end); {
				time.Sleep(2 * time.Millisecond)
			}
			time.Sleep(20 * time.Millisecond) // one more would come by now
			if got := lines.left.Load(); got != want {
				t.Fatalf("service %v, %s: the connections were left %d times, want %d", service, what, got, want)
			}
		}
		a.PhoneReturned()
		settled(0, "the app's start")
		a.PhoneLeft()
		a.PhoneReturned()
		settled(0, "a glance at another app")
		a.phoneLeft.Store(liveWall().Add(-phoneGoneAfter - time.Second).UnixNano())
		a.PhoneReturned()
		settled(1, "back after a while")
		a.PhoneReturned()
		settled(1, "told twice that it is back")
		a.phoneLeft.Store(liveWall().Add(time.Hour).UnixNano())
		a.PhoneReturned()
		settled(2, "the clock was set back meanwhile")
	}
}

func TestHowLongAwayIsGone(t *testing.T) {
	at := time.Unix(1_800_000_000, 0)
	for _, c := range []struct {
		away time.Duration
		gone bool
	}{{0, false}, {phoneGoneAfter, false}, {phoneGoneAfter + time.Millisecond, true}, {8 * time.Hour, true}, {-time.Second, true}} {
		if got := phoneGone(at, at.Add(c.away)); got != c.gone {
			t.Errorf("away %v: gone %v, want %v", c.away, got, c.gone)
		}
	}
}
