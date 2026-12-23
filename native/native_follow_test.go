//go:build !js

package main

import (
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/onetime"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Owner 2026-12-23: signed in to a site in a desktop card, the web view was
// taken back to the sign-in page, then blank. Its address and the card's are
// two things; only a change of the card's own moves the view.

// followRig is a card on screen whose address follows its web view, as the store's does.
type followRig struct {
	*windowRig
	view   *fakeView
	card   string   // the card's address
	events []string // what reached the card's Chrome, in order (UI thread)
}

func newFollowRig(t *testing.T, address string) *followRig {
	t.Helper()
	w, a := newWindowRig(t)
	r := &followRig{windowRig: w, card: address}
	r.draw()
	r.q.drainUntil(t, "the view made", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	r.view = a.made()[0]
	r.ready(t, r.view)
	r.draw()
	return r
}

func (r *followRig) draw() {
	ui.Render(func(c *ui.Context) {
		r.set.Show(c, app.NativeCard{ID: "c1", URL: r.card, Cookies: r.chrome, Navigated: func(to string) bool {
			if onetime.Address(to) {
				return false
			}
			if r.chrome.savedCount() > 0 {
				r.events = append(r.events, "cookies")
			}
			r.card = to
			r.events = append(r.events, to)
			return true
		}}, 400, 300, 8, false, func() {})
	}, 400, 300, 1)
}

func (r *followRig) hooks() viewHooks {
	r.view.mu.Lock()
	defer r.view.mu.Unlock()
	return r.view.hooks
}
func (r *followRig) loads() []string {
	r.view.mu.Lock()
	defer r.view.mu.Unlock()
	return slices.Clone(r.view.loads)
}

func TestAOneTimeReturnIsNotUndoneByTheCardsOldAddress(t *testing.T) {
	const login, home = "https://dash.example.com/login", "https://dash.example.com/home"
	const back = "https://dash.example.com/login/google?oidcJwt=eyJhbGciOiJSUzI1NiJ9.eyJuIjoxfQ.c2ln"
	r := newFollowRig(t, login)
	r.hooks().willGo(true)
	r.hooks().went(back)
	r.q.drainUntil(t, "the return lands", func() bool { return r.set.pages["c1"].want == back })
	r.draw()
	r.draw()
	if got := r.loads(); !slices.Equal(got, []string{login}) {
		t.Fatalf("the view was taken off its sign-in's return: %v", got)
	}
	if r.card != login || len(r.events) != 0 {
		t.Fatalf("the card followed to a one-time address: %s %v", r.card, r.events)
	}
	if held := r.set.Held(); len(held) != 1 || held[0].URL != login {
		t.Fatalf("the view stopped holding its card: %+v", held)
	}
	// Where the return leads, with no step of the person's in between, is the card's.
	r.hooks().went(home)
	r.q.drainUntil(t, "the card catches up", func() bool { return r.card == home })
	r.draw()
	if got := r.loads(); len(got) != 1 {
		t.Fatalf("the view loaded again: %v", got)
	}
}

func TestChromeHasTheSignInBeforeItFollows(t *testing.T) {
	r := newFollowRig(t, "https://dash.example.com/login")
	r.view.mu.Lock()
	r.view.jar = append(r.view.jar, source.CardCookie{Name: "session", Value: "signed-in", Domain: "dash.example.com", Path: "/"})
	r.view.mu.Unlock()
	r.hooks().willGo(true)
	r.hooks().went("https://dash.example.com/home")
	// Drawn meanwhile, the card still at its old address: the view stays.
	r.draw()
	r.q.drainUntil(t, "the card follows", func() bool { return len(r.events) > 0 })
	if want := []string{"cookies", "https://dash.example.com/home"}; !slices.Equal(r.events, want) {
		t.Fatalf("Chrome heard %v, want %v", r.events, want)
	}
	if got := r.loads(); len(got) != 1 {
		t.Fatalf("the view was loaded again: %v", got)
	}
	if held := r.set.Held(); len(held) != 1 || held[0].URL != "https://dash.example.com/home" {
		t.Fatalf("held: %+v", held)
	}
}

func TestTheCardsOwnNewAddressStillMovesTheView(t *testing.T) {
	r := newFollowRig(t, "https://dash.example.com/home")
	r.card = "https://dash.example.com/domains"
	r.draw()
	r.q.drainUntil(t, "the view loads it", func() bool { return len(r.loads()) == 2 })
	if got := r.loads()[1]; got != "https://dash.example.com/domains" {
		t.Fatalf("loaded %s", got)
	}
}

func TestHandOverGivesChromeTheViewsSignIn(t *testing.T) {
	r := newFollowRig(t, "https://dash.example.com/home")
	r.view.mu.Lock()
	r.view.jar = append(r.view.jar, source.CardCookie{Name: "session", Value: "signed-in", Domain: "dash.example.com", Path: "/"})
	r.view.mu.Unlock()
	done := make(chan struct{})
	go func() { r.set.HandOver(t.Context(), "c1"); r.set.HandOver(t.Context(), "no such card"); close(done) }()
	r.q.drainUntil(t, "handed over", func() bool {
		select {
		case <-done:
			return true
		default:
			return false
		}
	})
	if r.chrome.savedCount() != 1 {
		t.Fatalf("Chrome was given cookies %d times", r.chrome.savedCount())
	}
}

// 2026-12-23: the board's card was sent to about:blank and on to its address at
// once; the two loads ran side by side, the blank one landed last, and as an
// agent had just acted there the blank page became the card's address.
func TestTheLastAddressWinsWhenACardMovesTwice(t *testing.T) {
	const board = "http://127.0.0.1:52134/d/crew"
	r := newFollowRig(t, "http://127.0.0.1:49944/d/crew")
	slow := &slowJar{fakeView: r.view, hold: make(chan struct{}), asked: make(chan struct{}, 8)}
	r.set.pages["c1"].view = slow
	r.card = "about:blank"
	r.draw()
	<-slow.asked // the first load is reading the view's cookies
	r.card = board
	r.draw()
	close(slow.hold)
	r.q.drainUntil(t, "the card's address loads", func() bool { return slices.Contains(r.loads(), board) })
	time.Sleep(50 * time.Millisecond)
	if got := r.loads(); got[len(got)-1] != board || slices.Contains(got, "about:blank") {
		t.Fatalf("loaded %v, want only %s after the first", got, board)
	}
}

func TestABlankPageOfTheViewIsNeverTheCardsAddress(t *testing.T) {
	const board = "http://127.0.0.1:52134/d/crew"
	r := newFollowRig(t, board)
	r.hooks().willGo(true)
	r.hooks().went("about:blank")
	r.hooks().went(board + "#L3")
	r.q.drainUntil(t, "the next page is followed", func() bool { return len(r.events) > 0 })
	if r.events[0] != board+"#L3" {
		t.Fatalf("the card went to %v", r.events)
	}
}

// slowJar's first cookie read waits on hold.
type slowJar struct {
	*fakeView
	once  sync.Once
	hold  chan struct{}
	asked chan struct{}
}

func (v *slowJar) Cookies() ([]source.CardCookie, error) {
	v.once.Do(func() { v.asked <- struct{}{}; <-v.hold })
	return v.fakeView.Cookies()
}
