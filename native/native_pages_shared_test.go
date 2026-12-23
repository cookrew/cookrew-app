//go:build !js

package main

import (
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A phone's card pages (native_pages_phone.go): one web view at a time, its
// cookies the app's one store, set many at once and read only off the UI thread.

// storeView is a phone's view: a batch setter whose cookies must never be read on the UI thread.
type storeView struct {
	*fakeView
	mu        sync.Mutex
	batches   int
	frameDone chan struct{}
	readOnUI  bool
}

func (v *storeView) SharedStore() {}
func (v *storeView) SetCookies(list []source.CardCookie) []source.CardCookie {
	v.mu.Lock()
	v.batches++
	v.mu.Unlock()
	for _, c := range list {
		_ = v.fakeView.SetCookie(c)
	}
	return list
}

// Cookies waits for the frame that let the view go to end: read inside that
// frame (the UI thread), it would wait for itself, and say so.
func (v *storeView) Cookies() ([]source.CardCookie, error) {
	select {
	case <-v.frameDone:
	case <-time.After(time.Second):
		v.mu.Lock()
		v.readOnUI = true
		v.mu.Unlock()
	}
	return v.fakeView.Cookies()
}

type storeHost struct {
	*fakeHost
	frameDone chan struct{}
	mu        sync.Mutex
	views     []*storeView
}

func (h *storeHost) NewView(card string) (nativeView, error) {
	inner, _ := h.fakeHost.NewView(card)
	v := &storeView{fakeView: inner.(*fakeView), frameDone: h.frameDone}
	h.mu.Lock()
	h.views = append(h.views, v)
	h.mu.Unlock()
	return v, nil
}

func (h *storeHost) made() []*storeView {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]*storeView(nil), h.views...)
}

func TestAPhoneKeepsOneCardsPageAndHandsItsSignInBackOffTheUIThread(t *testing.T) {
	q := uiQueue{ch: make(chan func(), 64)}
	frameDone := make(chan struct{})
	host := &storeHost{fakeHost: &fakeHost{name: "phone", q: q}, frameDone: frameDone}
	ctx := t.Context()
	set := newNativeSet(ctx, func() nativeHost { return host })
	set.keep = 1
	mac := &chrome{}
	show := func(id string) {
		ui.Render(func(c *ui.Context) {
			set.Show(c, app.NativeCard{ID: id, URL: "https://example.com/" + id, Cookies: mac}, 390, 700, 0, false, func() {})
		}, 390, 700, 1)
	}
	show("c1")
	q.drainUntil(t, "c1's view made", func() bool { p := set.pages["c1"]; return p != nil && p.view != nil })
	first := host.made()[0]
	if first.batches != 1 || len(first.jar) != 1 {
		t.Fatalf("the Mac's cookies were not set in one batch: %d batches, jar %v", first.batches, first.jar)
	}
	// The person signs in on the phone.
	_ = first.fakeView.SetCookie(source.CardCookie{Name: "login", Value: "phone", Domain: "example.com", Path: "/"})

	show("c2")
	close(frameDone)
	q.drainUntil(t, "c2's view made", func() bool { p := set.pages["c2"]; return p != nil && p.view != nil })
	if _, kept := set.pages["c1"]; kept || len(set.pages) != 1 {
		t.Fatalf("a phone keeps one card's page: %d kept", len(set.pages))
	}
	deadline := time.Now().Add(2 * time.Second)
	for (mac.savedCount() == 0 || !first.wasDestroyed()) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if mac.savedCount() == 0 || mac.saved[0][0].Name != "login" {
		t.Fatalf("the phone's sign-in did not go back to the Mac: %+v", mac.saved)
	}
	if !first.wasDestroyed() {
		t.Fatal("c1's view was not let go")
	}
	if first.readOnUI {
		t.Fatal("a phone's store was read on the UI thread")
	}
}

// 云窗 (12-10, S24): a phone's web view is the card's browser. Where the person
// goes in it, the Mac's Chrome must not go too: following loaded GitHub's 2FA
// page there, which dropped the phone's sign-in request. A desktop still follows.
func TestAPhonesCardDoesNotFollowThePersonsSteps(t *testing.T) {
	for _, tc := range []struct {
		follows bool
		want    int
	}{{true, 1}, {false, 0}} {
		set := newNativeSet(t.Context(), func() nativeHost { return nil })
		set.follows = tc.follows
		followed := 0
		p := &nativePage{card: "c1", want: "https://github.com/login", userNav: time.Now(), follow: func(string) bool { followed++; return true }}
		set.navigated(p, "https://github.com/sessions/two-factor/mobile?auto=true")
		if followed != tc.want {
			t.Fatalf("follows=%v: the card's Chrome followed %d times, want %d", tc.follows, followed, tc.want)
		}
	}
	if cardFollows != true { // this test file runs on a desktop: its own constant
		t.Fatal("a desktop card stopped following its view")
	}
}
