//go:build !js

package main

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// The web views say how a card gets to them (app · phone_page_choice.go): a
// desktop without being asked, a phone (cardOptIn) only when the person asks.
var (
	_ app.NativeOptIn = (*nativeSet)(nil)
	_ app.NativeLetGo = (*nativeSet)(nil)
)

func TestADesktopsWebViewNeedsNoAsking(t *testing.T) {
	r, _ := newWindowRig(t)
	if r.set.OptIn() {
		t.Fatal("a desktop's own cards wait to be asked for its web view (owner 12-07: they never do)")
	}
}

// Back to the Mac's page (or a handoff opening): the card's web view goes at
// once, and what the person signed in to in it reaches the card's Chrome first.
func TestLetGoHandsTheLoginsBackAndTheViewGoes(t *testing.T) {
	r, a := newWindowRig(t)
	r.show()
	r.q.drainUntil(t, "the view made", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	view := a.made()[0]
	r.ready(t, view)
	view.SetCookie(source.CardCookie{Name: "login", Value: "phone", Domain: "example.com", Path: "/"})
	before := r.chrome.savedCount()
	r.set.LetGo("c1")
	if r.set.pages["c1"] != nil {
		t.Fatal("the card still has its web view")
	}
	r.q.drainUntil(t, "the login handed back and the view gone", func() bool {
		return r.chrome.savedCount() > before && view.wasDestroyed()
	})
	found := false
	r.chrome.mu.Lock()
	for _, batch := range r.chrome.saved {
		for _, c := range batch {
			found = found || (c.Name == "login" && c.Value == "phone")
		}
	}
	r.chrome.mu.Unlock()
	if !found {
		t.Fatalf("the sign-in did not reach the card's Chrome: %v", r.chrome.saved)
	}
	r.set.LetGo("c1") // nothing left: nothing happens
	r.set.LetGo("nope")
}
