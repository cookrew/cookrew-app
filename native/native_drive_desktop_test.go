//go:build !js

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
)

// Owner 12-07 (option A, step 2; engine: "Desktop web view"): while this app
// holds a card in its web view, the agents' page verbs act in it.

// shownCard is the rig's card c1, its view made in A and its page in.
func shownCard(t *testing.T) (*windowRig, *fakeView) {
	t.Helper()
	r, a := newWindowRig(t)
	r.show()
	r.q.drainUntil(t, "the view made", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	v := a.made()[0]
	r.ready(t, v)
	r.show()
	return r, v
}

// run is Run off the UI thread, the rig's UI thread drained meanwhile.
func (r *windowRig) run(t *testing.T, card string, op app.NativeOp) (any, error) {
	t.Helper()
	type answer struct {
		v   any
		err error
	}
	got := make(chan answer, 1)
	go func() {
		v, err := r.set.Run(context.Background(), card, op)
		got <- answer{v, err}
	}()
	var a answer
	r.q.drainUntil(t, "the run answered", func() bool {
		select {
		case a = <-got:
			return true
		default:
			return false
		}
	})
	return a.v, a.err
}

func TestACardIsHeldWhileItsViewIsLoadedAtTheCardsAddress(t *testing.T) {
	r, a := newWindowRig(t)
	if len(r.set.Held()) != 0 {
		t.Fatal("held before any view")
	}
	r.show()
	r.q.drainUntil(t, "the view made", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	if len(r.set.Held()) != 0 {
		t.Fatal("held before its page was in: an agent would act on a blank view")
	}
	r.ready(t, a.made()[0])
	// Made and loaded as the card went off screen, no frame laid it out: a
	// 0×0 hidden page (TG 12-20), so its Chrome keeps the agents' steps.
	if len(r.set.Held()) != 0 {
		t.Fatal("held before any frame laid its view out: an agent would read a 0×0 page")
	}
	r.show()
	if h := r.set.Held(); len(h) != 1 || h[0] != (app.NativeHold{Card: "c1", URL: "https://example.com/"}) {
		t.Fatalf("held: %+v", h)
	}
	// A skin switch replaces the window: nothing is held until the new view is in.
	r.switchTo(&fakeHost{name: "B", q: r.q})
	r.show()
	r.q.drainUntil(t, "the old views let go", func() bool { return len(r.set.Held()) == 0 })
}

// Owner 12-22: the TG card had been on screen, then the Mac was locked. Its
// view's page was hidden and stood still, yet agents were still sent to it.
func TestAViewOutOfSightGivesItsCardBackToChrome(t *testing.T) {
	r, v := shownCard(t)
	see := func(seen bool) {
		v.mu.Lock()
		v.unseen = !seen
		v.mu.Unlock()
	}
	// held is whether the view holds its card for the agents' steps: loaded, and in sight.
	held := func() bool {
		h := r.set.Held()
		if len(h) != 1 {
			t.Fatalf("a loaded view was not said: %+v", h)
		}
		return !h[0].Unseen
	}
	unseenFor := func(d time.Duration) {
		r.set.mu.Lock()
		h := r.set.held["c1"]
		h.seenAt = time.Now().Add(-d)
		r.set.held["c1"] = h
		r.set.mu.Unlock()
	}
	unseenFor(time.Hour)
	if !held() {
		t.Fatal("a visible view does not hold its card")
	}
	see(false)
	if !held() {
		t.Fatal("a glance at another app took an agent off the page it was filling in")
	}
	unseenFor(nativeUnseenKeep)
	if held() {
		t.Fatal("a view out of sight still holds its card")
	}
	// Its page going somewhere, still out of sight, is not being seen.
	r.set.syncHeld(r.set.pages["c1"])
	if held() {
		t.Fatal("held again with nobody seeing it")
	}
	see(true)
	if !held() {
		t.Fatal("back on screen, the view does not hold its card")
	}
}

// Owner 12-22: a QR code scanned in the TG card signed its view in with no page
// load, so its Chrome never got the sign-in; the Mac locked, and agents were
// sent to a Chrome on the sign-in page.
func TestASignInWithNoPageLoadReachesChromeBeforeTheCardDoes(t *testing.T) {
	r, v := shownCard(t)
	mac := &storageSaver{chrome: r.chrome}
	view := &storageView{fakeView: v, answer: `{"origin":"https://example.com","items":[["user_auth","scanned"]]}`}
	p := r.set.pages["c1"]
	p.setCookies(mac)
	p.view = view
	r.set.syncHeld(p)
	r.set.Held()
	if mac.count() != 0 {
		t.Fatal("sent while the view is in sight")
	}
	unsee := func(unseen bool) { v.mu.Lock(); v.unseen = unseen; v.mu.Unlock() }
	unsee(true)
	if len(r.set.Held()) != 1 {
		t.Fatal("the card went to Chrome before its sign-in could")
	}
	r.q.drainUntil(t, "the sign-in sent", func() bool { return mac.count() == 1 })
	view.answer = `{"origin":"https://example.com","items":[["user_auth","again"]]}`
	r.set.Held()
	time.Sleep(20 * time.Millisecond)
	if mac.count() != 1 {
		t.Fatal("sent more than once while out of sight")
	}
	unsee(false)
	r.set.Held()
	unsee(true)
	r.set.Held()
	r.q.drainUntil(t, "sent again the next time it leaves", func() bool { return mac.count() == 2 })
}

func TestAnAgentsStepsRunInTheWebView(t *testing.T) {
	r, v := shownCard(t)
	if got, err := r.run(t, "c1", app.NativeOp{Op: "eval", Expr: "document.title"}); err != nil || got != "evaluated" {
		t.Fatalf("eval: %v %v", got, err)
	}
	if got, err := r.run(t, "c1", app.NativeOp{Op: "click", X: 50, Y: 60}); err != nil || got != "trusted" {
		t.Fatalf("click: %v %v", got, err)
	}
	if len(v.presses) != 1 || v.presses[0] != [2]float64{50, 60} {
		t.Fatalf("pressed: %v", v.presses)
	}
	// Off screen: no press, and the daemon clicks through the page.
	v.mu.Lock()
	v.unplaced = true
	v.mu.Unlock()
	if got, _ := r.run(t, "c1", app.NativeOp{Op: "click", X: 1, Y: 2}); got != nativeUnplaced {
		t.Fatalf("an unplaced view answered %v", got)
	}
	if _, err := r.run(t, "nobody", app.NativeOp{Op: "eval", Expr: "1"}); err == nil {
		t.Fatal("a card with no view here answered")
	}
}

// A step the agent took counts as the person's: where the page goes next
// (a form it submitted) becomes the card's, and its Chrome follows.
func TestWhereAnAgentsStepTakesThePageTheCardFollows(t *testing.T) {
	r, v := shownCard(t)
	followed := ""
	r.set.pages["c1"].follow = func(url string) bool { followed = url; return true }
	r.run(t, "c1", app.NativeOp{Op: "eval", Expr: "form.requestSubmit()"})
	v.mu.Lock()
	h := v.hooks
	v.mu.Unlock()
	h.went("https://example.com/done")
	r.q.drainUntil(t, "the navigation lands", func() bool { return followed != "" })
	if followed != "https://example.com/done" {
		t.Fatalf("followed %q", followed)
	}
	if held := r.set.Held(); len(held) != 1 || held[0].URL != "https://example.com/done" {
		t.Fatalf("still held at the old address: %+v", held)
	}
}

func pngOf(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(1, 1, color.RGBA{R: 255, A: 255})
	var b bytes.Buffer
	png.Encode(&b, img)
	return b.Bytes()
}

func TestACaptureIsAJPEGOfWhatTheViewShows(t *testing.T) {
	r, v := shownCard(t)
	v.mu.Lock()
	v.png = pngOf(t, 4, 3)
	v.mu.Unlock()
	got, err := r.run(t, "c1", app.NativeOp{Op: "capture"})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := base64.StdEncoding.DecodeString(got.(map[string]any)["jpeg"].(string))
	if cfg, err := jpeg.DecodeConfig(bytes.NewReader(raw)); err != nil || cfg.Width != 4 || cfg.Height != 3 {
		t.Fatalf("not a 4x3 JPEG: %+v %v", cfg, err)
	}
}

// The press finds the card's WKWebView by its data store, which MyGo names
// from the session: this is the id of a store WebKit made for a real card.
func TestTheStoreIDIsMyGosForTheCardsSession(t *testing.T) {
	if got := mygoStoreID("cookrew-card-3c01f5c6-8bc4-4653-9b20-0994f7c034e4"); got != "1578f3b4-36ec-865d-a9fe-301d09867e5a" {
		t.Fatalf("store id %s", got)
	}
}
