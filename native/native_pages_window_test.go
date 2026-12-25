//go:build !js

package main

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Version Man, 12-07: a skin switch (Glass ↔ the rest) opens a new desktop
// window and closes the old one (0.7.21, main.go · getWin). A web view lives in
// its window: once the window is another, none of the old one's may be shown
// or used, and the card's page comes back in the new one.

// uiQueue is the UI thread of the fake windows: what Update asks runs when the test drains it.
type uiQueue struct{ ch chan func() }

func (q uiQueue) drainUntil(t *testing.T, what string, done func() bool) {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for !done() {
		select {
		case fn := <-q.ch:
			fn()
		case <-time.After(5 * time.Millisecond): // what runs off the UI thread lands meanwhile
		case <-deadline:
			t.Fatalf("never: %s", what)
		}
	}
}

type fakeHost struct {
	name    string
	q       uiQueue
	mu      sync.Mutex
	updates int
	views   []*fakeView
	hold    chan struct{} // NewView waits on it when set
	// cookiesOnUI: a cookie is set on the UI thread, as MyGo's session does
	// it (cookies.go · nativeCall posts to the main thread and waits).
	cookiesOnUI bool
}

func (h *fakeHost) Update(fn func()) {
	h.mu.Lock()
	h.updates++
	h.mu.Unlock()
	h.q.ch <- fn
}

func (h *fakeHost) NewView(card string) (nativeView, error) {
	if h.hold != nil {
		<-h.hold
	}
	v := &fakeView{host: h, card: card}
	h.mu.Lock()
	h.views = append(h.views, v)
	h.mu.Unlock()
	return v, nil
}

func (h *fakeHost) made() []*fakeView {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]*fakeView(nil), h.views...)
}

func (h *fakeHost) updateCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.updates
}

type fakeView struct {
	host      *fakeHost
	card      string
	mu        sync.Mutex
	hooks     viewHooks
	loads     []string
	jar       []source.CardCookie
	gone      bool
	destroyed bool
	shown     int
	presses   [][2]float64
	unplaced  bool
	unseen    bool // off screen, covered or behind the lock screen
	png       []byte
	evals     []string
}

func (v *fakeView) Element(c *ui.Context) ui.Element {
	v.mu.Lock()
	v.shown++
	v.mu.Unlock()
	return ui.Box(c)
}
func (v *fakeView) LoadURL(url string) error {
	v.mu.Lock()
	v.loads = append(v.loads, url)
	v.mu.Unlock()
	return nil
}
func (v *fakeView) LoadHTML(html, _ string) {
	v.mu.Lock()
	v.loads = append(v.loads, "html:"+html)
	v.mu.Unlock()
}
func (v *fakeView) Eval(_ context.Context, js string) (any, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.evals = append(v.evals, js)
	return "evaluated", nil
}
func (v *fakeView) SetCookie(c source.CardCookie) error {
	if v.host.cookiesOnUI {
		done := make(chan struct{})
		v.host.q.ch <- func() { close(done) }
		<-done
	}
	v.mu.Lock()
	v.jar = append(v.jar, c)
	v.mu.Unlock()
	return nil
}
func (v *fakeView) Cookies() ([]source.CardCookie, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	return append([]source.CardCookie(nil), v.jar...), nil
}
func (v *fakeView) Listen(h viewHooks) { v.mu.Lock(); v.hooks = h; v.mu.Unlock() }
func (v *fakeView) Destroy()           { v.mu.Lock(); v.gone, v.destroyed = true, true; v.mu.Unlock() }
func (v *fakeView) Press(x, y float64) (bool, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.presses = append(v.presses, [2]float64{x, y})
	return !v.unplaced, nil
}
func (v *fakeView) Seen() (bool, bool)       { v.mu.Lock(); defer v.mu.Unlock(); return !v.unseen, true }
func (v *fakeView) Capture() ([]byte, error) { return v.png, nil }
func (v *fakeView) Gone() bool               { v.mu.Lock(); defer v.mu.Unlock(); return v.gone }
func (v *fakeView) timesShown() int          { v.mu.Lock(); defer v.mu.Unlock(); return v.shown }
func (v *fakeView) wasDestroyed() bool       { v.mu.Lock(); defer v.mu.Unlock(); return v.destroyed }

// chrome is the card's Chrome as the daemon gives it: what it sends, what it got back.
type chrome struct {
	mu    sync.Mutex
	saved [][]source.CardCookie
}

func (c *chrome) CardCookies(context.Context, string) ([]source.CardCookie, error) {
	return []source.CardCookie{{Name: "sid", Value: "chrome", Domain: "example.com", Path: "/"}}, nil
}
func (c *chrome) SaveCardCookies(_ context.Context, _ string, cookies []source.CardCookie) error {
	c.mu.Lock()
	c.saved = append(c.saved, cookies)
	c.mu.Unlock()
	return nil
}
func (c *chrome) savedCount() int { c.mu.Lock(); defer c.mu.Unlock(); return len(c.saved) }

type windowRig struct {
	set     *nativeSet
	mu      sync.Mutex
	current *fakeHost
	q       uiQueue
	chrome  *chrome
}

func newWindowRig(t *testing.T) (*windowRig, *fakeHost) {
	q := uiQueue{ch: make(chan func(), 64)}
	a := &fakeHost{name: "A", q: q}
	r := &windowRig{current: a, q: q, chrome: &chrome{}}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	r.set = newNativeSet(ctx, func() nativeHost {
		r.mu.Lock()
		defer r.mu.Unlock()
		return r.current
	})
	return r, a
}

func (r *windowRig) switchTo(h *fakeHost) {
	r.mu.Lock()
	old := r.current
	r.current = h
	r.mu.Unlock()
	// main.go closes the old window, which takes its web views with it.
	for _, v := range old.made() {
		v.mu.Lock()
		v.gone = true
		v.mu.Unlock()
	}
}

func (r *windowRig) show() bool { return r.showFrozen(false) }

// showFrozen draws the card under a sheet (frozen: a picture of its view, never the cast).
func (r *windowRig) showFrozen(frozen bool) bool {
	shown := false
	ui.Render(func(c *ui.Context) {
		shown = r.set.Show(c, app.NativeCard{ID: "c1", URL: "https://example.com/", Cookies: r.chrome}, 400, 300, 8, frozen, func() {})
	}, 400, 300, 1)
	return shown
}

// ready makes the view's page say its DOM is in, and lets the store hear it.
func (r *windowRig) ready(t *testing.T, v *fakeView) {
	v.mu.Lock()
	h := v.hooks
	v.mu.Unlock()
	h.ready()
	r.q.drainUntil(t, "the page's DOM ready lands", func() bool { p := r.set.pages["c1"]; return p != nil && p.ready })
}

func TestAWindowSwitchNeverUsesTheOldWindowsWebView(t *testing.T) {
	r, a := newWindowRig(t)
	if r.show() {
		t.Fatal("drawn before a web view was made: this app draws its loading sheet then")
	}
	r.q.drainUntil(t, "the view made in A", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	oldView := a.made()[0]
	r.ready(t, oldView)
	if !r.show() || oldView.timesShown() == 0 {
		t.Fatal("A's web view is not shown")
	}
	// Its page set a cookie of its own (a sign-in): it must reach Chrome when the view goes.
	oldView.SetCookie(source.CardCookie{Name: "login", Value: "native", Domain: "example.com", Path: "/"})

	b := &fakeHost{name: "B", q: r.q}
	r.switchTo(b)
	beforeA := a.updateCount()
	shownBefore := oldView.timesShown()
	if r.show() {
		t.Fatal("drawn in the new window before its own web view was made (the loading sheet shows meanwhile)")
	}
	if oldView.timesShown() != shownBefore {
		t.Fatal("the closed window's web view was drawn after the switch")
	}
	r.q.drainUntil(t, "the view made in B", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	if len(b.made()) != 1 || len(a.made()) != 1 {
		t.Fatalf("views made: A %d, B %d", len(a.made()), len(b.made()))
	}
	newView := b.made()[0]
	if p := r.set.pages["c1"]; p.view != nativeView(newView) || p.host != nativeHost(b) {
		t.Fatal("the card's view is not the new window's")
	}
	r.ready(t, newView)
	if !r.show() || newView.timesShown() == 0 {
		t.Fatal("the new window's web view is not shown")
	}
	if a.updateCount() != beforeA {
		t.Fatalf("%d updates went to the closed window after the switch", a.updateCount()-beforeA)
	}
	if len(newView.loads) != 1 || newView.loads[0] != "https://example.com/" {
		t.Fatalf("the new view loaded %v", newView.loads)
	}
	deadline := time.Now().Add(2 * time.Second)
	for r.chrome.savedCount() == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if r.chrome.savedCount() == 0 || r.chrome.saved[0][0].Name != "login" {
		t.Fatalf("the old view's own login did not go back to Chrome: %+v", r.chrome.saved)
	}
}

// A web view still being made in the old window when it is replaced is let go
// as soon as it exists, and never shown.
func TestAViewMadeInAWindowThatWentIsNeverShown(t *testing.T) {
	r, a := newWindowRig(t)
	a.hold = make(chan struct{})
	r.show()
	b := &fakeHost{name: "B", q: r.q}
	r.switchTo(b)
	r.show() // the new window's: the card is made again there
	close(a.hold)
	r.q.drainUntil(t, "both made", func() bool { return len(a.made()) == 1 && len(b.made()) == 1 })
	r.q.drainUntil(t, "the card's view is B's", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	if p := r.set.pages["c1"]; p.view != nativeView(b.made()[0]) {
		t.Fatal("the card took the old window's view")
	}
	deadline := time.Now().Add(2 * time.Second)
	for !a.made()[0].wasDestroyed() && !a.made()[0].Gone() && time.Now().Before(deadline) {
		select {
		case fn := <-r.q.ch:
			fn()
		case <-time.After(10 * time.Millisecond):
		}
	}
	if !a.made()[0].Gone() {
		t.Fatal("the old window's late view was kept")
	}
	r.ready(t, b.made()[0])
	r.show()
	if a.made()[0].timesShown() != 0 {
		t.Fatal("the old window's view was drawn")
	}
}

// A skin switch with no browser card on screen: main.go says so before the old
// window closes, and every view of it goes then, its own logins handed back.
func TestAWindowReplacedWithNoCardShownStillLetsGoOfItsViews(t *testing.T) {
	r, a := newWindowRig(t)
	r.show()
	r.q.drainUntil(t, "the view made in A", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	view := a.made()[0]
	r.ready(t, view)
	view.SetCookie(source.CardCookie{Name: "login", Value: "native", Domain: "example.com", Path: "/"})
	// No frame shows the card from here on: the rail is folded, another view is open.
	r.set.WindowReplaced()
	b := &fakeHost{name: "B", q: r.q}
	r.switchTo(b)
	if len(r.set.pages) != 0 {
		t.Fatal("pages of the old window kept")
	}
	deadline := time.Now().Add(2 * time.Second)
	for (r.chrome.savedCount() == 0 || !view.Gone()) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if r.chrome.savedCount() == 0 || r.chrome.saved[0][0].Name != "login" {
		t.Fatalf("its login was not handed back: %+v", r.chrome.saved)
	}
	if !view.wasDestroyed() && !view.Gone() {
		t.Fatal("the old view was kept")
	}
	// Shown again later: made in the new window.
	r.show()
	r.q.drainUntil(t, "a view in B", func() bool { return len(b.made()) == 1 })
	if len(a.made()) != 1 {
		t.Fatal("made again in the old window")
	}
}

// Owner 12-07: 「desktop始终使用webview渲染，不走回退」. A card whose page the web
// view can show is drawn by the view from its first frame, loading included;
// the cast is never drawn for it.
func TestACardIsDrawnByItsViewWhileThePageLoads(t *testing.T) {
	r, a := newWindowRig(t)
	if r.show() {
		t.Fatal("drawn before its view existed")
	}
	r.q.drainUntil(t, "the view made", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	v := a.made()[0]
	r.q.drainUntil(t, "its first frame drawn", func() bool {
		if !r.show() {
			return false
		}
		return v.timesShown() > 0
	})
	if p := r.set.pages["c1"]; p.ready {
		t.Fatal("the page was ready already: this is meant to be the loading case")
	}
	if len(r.set.Held()) != 0 {
		t.Fatal("held before its page was in: an agent would act on a blank view")
	}
}

// A page that cannot load says so over its view: a dead board port is not a
// blank card, and never the cast.
func TestAPageThatCannotLoadSaysSoOverItsView(t *testing.T) {
	r, a := newWindowRig(t)
	r.show()
	r.q.drainUntil(t, "the view made", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	v := a.made()[0]
	v.mu.Lock()
	failed := v.hooks.failed
	v.mu.Unlock()
	failed("Could not connect to the server.")
	r.q.drainUntil(t, "the failure lands", func() bool { return r.set.Failed("c1") != "" })
	if got := r.set.Failed("c1"); got != "Could not connect to the server." {
		t.Fatalf("failed: %q", got)
	}
	if !r.show() || v.timesShown() == 0 {
		t.Fatal("a page that failed is not drawn by its view")
	}
}

// A sheet over the stage takes no wheel (app/native_held.go): the view is not
// built once a picture of it was taken, and that picture is drawn instead.
func TestUnderASheetTheCardsPictureIsDrawnNotItsView(t *testing.T) {
	r, v := shownCard(t)
	png := pngOf(t, 2, 2)
	v.mu.Lock()
	v.png = png
	v.mu.Unlock()
	shown := 0
	r.q.drainUntil(t, "a picture taken since the sheet opened", func() bool {
		shown += boolInt(r.showFrozen(true))
		st, ok := r.set.stills["c1"]
		return ok && st.img != nil
	})
	if !r.showFrozen(true) {
		t.Fatal("nothing drawn under the sheet")
	}
	before := v.timesShown()
	r.showFrozen(true)
	if v.timesShown() != before {
		t.Fatal("the view was built while its picture stood in for it")
	}
	// The sheet closes: the view is built and drawn again.
	if !r.show() || v.timesShown() == before {
		t.Fatal("the view did not come back once the sheet closed")
	}
	_ = shown
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// Owner 12-08: 「agents页面已进入就卡死」. Setting a card's cookies runs on the UI
// thread, and the UI thread takes the page's lock every frame it draws the
// card: the cookies must never be set with that lock held, or the app freezes.
func TestSettingACardsCookiesNeverFreezesTheUIThread(t *testing.T) {
	r, a := newWindowRig(t)
	a.cookiesOnUI = true
	made := make(chan struct{})
	go func() {
		for {
			if p := r.set.pages["c1"]; p != nil && p.view != nil {
				close(made)
				return
			}
			r.show() // the UI thread draws the card each frame
			select {
			case fn := <-r.q.ch:
				fn()
			case <-time.After(2 * time.Millisecond):
			}
		}
	}()
	select {
	case <-made:
	case <-time.After(3 * time.Second):
		t.Fatal("the UI thread froze while the card's cookies were set")
	}
}

// A sealed page (a page someone else sent) navigates nowhere of itself; an ordinary card's page does.
func TestASealedPageIsRefusedEveryNavigationOfItsOwn(t *testing.T) {
	r, a := newWindowRig(t)
	draw := func(sealed bool) {
		ui.Render(func(c *ui.Context) {
			r.set.Show(c, app.NativeCard{ID: "c1", URL: "about:blank#h1", HTML: "<p>x</p>", Sealed: sealed}, 400, 300, 8, false, func() {})
		}, 400, 300, 1)
	}
	draw(true)
	r.q.drainUntil(t, "the view made", func() bool { p := r.set.pages["c1"]; return p != nil && p.view != nil })
	v := a.made()[0]
	v.mu.Lock()
	h := v.hooks
	v.mu.Unlock()
	if h.willGo(true) || h.willGo(false) {
		t.Fatal("a sealed page was let navigate")
	}
	draw(false)
	if !h.willGo(true) {
		t.Fatal("an ordinary page was refused a navigation")
	}
}

// Another machine's file artifact shown in this window's web view (app/native_away.go) is no
// card of this machine: its view is made, loaded with the bytes and shown, and never said to
// this machine's daemon as held, so no agent's step is sent to it.
func TestAnotherMachinesFileIsShownAndNeverHeld(t *testing.T) {
	r, a := newWindowRig(t)
	const id = "studio/f1"
	away := app.NativeCard{ID: id, URL: "about:blank#abc", HTML: "<p>report</p>", Away: true}
	show := func() bool {
		shown := false
		ui.Render(func(c *ui.Context) { shown = r.set.Show(c, away, 400, 300, 8, false, func() {}) }, 400, 300, 1)
		return shown
	}
	show()
	r.q.drainUntil(t, "the view made", func() bool { p := r.set.pages[id]; return p != nil && p.view != nil })
	v := a.made()[0]
	v.mu.Lock()
	h := v.hooks
	v.mu.Unlock()
	h.ready()
	r.q.drainUntil(t, "the file's page in", func() bool { p := r.set.pages[id]; return p != nil && p.ready })
	if !show() || v.timesShown() == 0 {
		t.Fatal("the file's page is not shown")
	}
	if p := r.set.pages[id]; !p.placed || !p.away {
		t.Fatalf("the page: placed %v, away %v", p.placed, p.away)
	}
	if held := r.set.Held(); len(held) != 0 {
		t.Fatalf("another machine's file is held for this machine's agents: %+v", held)
	}
}
