package app

import (
	"context"
	"image"
	"image/color"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// fakeNative stands for the desktop's web views: it paints a white sheet
// where the web view would be, with what is over it, once ready.
type fakeNative struct {
	ready    bool
	shown    []NativeCard
	rects    map[string]NativeRect
	vw, vh   float64
	asked    []string
	frozen   bool
	frozenAt []bool
	failed   string
}

func (f *fakeNative) Failed(string) string { return f.failed }

func (f *fakeNative) Show(c *ui.Context, card NativeCard, w, h, radius float32, frozen bool, over func()) bool {
	f.shown = append(f.shown, card)
	f.frozen = frozen
	f.frozenAt = append(f.frozenAt, frozen)
	if !f.ready {
		return false
	}
	ui.Box(c).Size(w, h).Background(ui.RGB(0xff, 0xff, 0xff)).Children(over)
	return true
}

func (f *fakeNative) Run(context.Context, string, NativeOp) (any, error) { return nil, nil }
func (f *fakeNative) Held() []NativeHold                                 { return nil }

func (f *fakeNative) Targets(card string, labels []string) (map[string]NativeRect, float64, float64) {
	f.asked = append(f.asked, labels...)
	return f.rects, f.vw, f.vh
}

// cookieSource is the desktop's source: the owner's, which carries a card's
// cookies. The store patches a card off the UI thread (browser_layer.go ·
// patchBrowser), so what it was told is kept under a lock.
type cookieSource struct {
	source.Source
	mu      sync.Mutex
	patched []map[string]any
}

// patches is what the store has sent so far, a copy.
func (s *cookieSource) patches() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]map[string]any(nil), s.patched...)
}

func (*cookieSource) CardCookies(context.Context, string) ([]source.CardCookie, error) {
	return nil, nil
}
func (*cookieSource) SaveCardCookies(context.Context, string, []source.CardCookie) error {
	return nil
}
func (s *cookieSource) UpdateNode(_ context.Context, _ string, patch map[string]any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.patched = append(s.patched, patch)
	return nil
}

func nativeStore(t *testing.T, url string, native *fakeNative) (*Store, *castView) {
	t.Helper()
	s, _, _ := cursorPage(t)
	src := &cookieSource{Source: s.src}
	s.src, s.ctx, s.Native = src, context.Background(), native
	s.update = func(fn func()) { fn() }
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: "c1", Kind: "browser", Name: "Docs", URL: url})
	v := &castView{id: "c1", open: true, line: p3QuietLine{}, w: cursorPageW, h: cursorPageH}
	v.overlay = func(c *ui.Context, fx, fy, fw, fh float32) { s.drawCursors(c, "c1", fx, fy, fw, fh) }
	v.native = s.nativeFor(v)
	return s, v
}

func TestAWebPageShowsInTheWebViewOnceItIsReady(t *testing.T) {
	native := &fakeNative{}
	s, v := nativeStore(t, "https://docs.example/start", native)
	if v.native == nil {
		t.Fatal("the desktop's own card has no web view")
	}
	k := InkOf(s.Skin, false)
	ui.Render(func(c *ui.Context) { v.pageView(c, k, "page", 600, 400) }, 600, 400, 1)
	if len(native.shown) == 0 || native.shown[0].URL != "https://docs.example/start" || native.shown[0].Cookies == nil {
		t.Fatalf("asked: %+v", native.shown)
	}
	native.ready = true
	img := ui.Render(func(c *ui.Context) { v.pageView(c, k, "page", 600, 400) }, 600, 400, 1)
	if r, g, b, _ := img.At(300, 200).RGBA(); r>>8 != 0xff || g>>8 != 0xff || b>>8 != 0xff {
		t.Fatalf("the web view's sheet is not where the page is: %v", color.RGBAModel.Convert(img.At(300, 200)))
	}
}

// Owner 12-07 「为什么只有TODO是高保真，其他的browser呢？」: most browser cards are
// the crew's own HTML files (file://), and those show in the web view too.
// Owner 12-07: a blank card is blank in the web view too, not left on the cast.
func TestABlankCardShowsInTheWebView(t *testing.T) {
	native := &fakeNative{ready: true}
	s, v := nativeStore(t, "about:blank", native)
	ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
	if len(native.shown) == 0 || native.shown[0].URL != "about:blank" {
		t.Fatalf("about:blank stayed on the cast: %+v", native.shown)
	}
}

func TestAFileOfThisMachineShowsInTheWebView(t *testing.T) {
	for _, url := range []string{"file:///Users/me/work/outputs/report.html", "file:///tmp/a%20b.html#part", "file://localhost/tmp/a.html"} {
		native := &fakeNative{ready: true}
		s, v := nativeStore(t, url, native)
		ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
		if len(native.shown) == 0 || native.shown[0].URL != url {
			t.Errorf("%s stayed on the cast: %+v", url, native.shown)
		}
	}
}

func TestOnlyWebPagesOfThisMachineGoToTheWebView(t *testing.T) {
	for _, url := range []string{"screen://main", "window://Simulator?id=1", "about:srcdoc", "file:///", "file://otherhost/a.html"} {
		native := &fakeNative{ready: true}
		s, v := nativeStore(t, url, native)
		ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
		if len(native.shown) != 0 {
			t.Errorf("%s went to the web view", url)
		}
	}
	// A source with no cookies to give (the console's, a remote machine's): never.
	s, _, _ := cursorPage(t)
	s.Native = &fakeNative{ready: true}
	if s.nativeFor(&castView{id: "c1"}) != nil {
		t.Error("a source with no card cookies got a web view")
	}
}

// A card the person is signing in to themselves (browser handoff --signin) stays
// on the cast — the Mac's real browser, paired and read-only until Take control —
// and is never rendered locally on the phone, so its session cannot be pulled here.
func TestASignInHandoffCardStaysOnTheCast(t *testing.T) {
	native := &fakeNative{ready: true}
	s, v := nativeStore(t, "https://github.com/login", native)
	ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
	if len(native.shown) == 0 {
		t.Fatal("an ordinary web card did not show in the web view")
	}
	// The same card, now under a sign-in handoff, must not render locally.
	native.shown = nil
	s.Workspace.Nodes[len(s.Workspace.Nodes)-1].SigninHandoff = true
	ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
	if len(native.shown) != 0 {
		t.Fatalf("a sign-in handoff card was rendered locally instead of on the cast: %+v", native.shown)
	}
}

// The live transition: a locally rendered card detaches to the cast the moment
// the owner's handoff stream says it is being signed in to, and STAYS on the cast
// after hand-back — a desktop-session-only card is never switched back to a local
// render. An agent handoff (not a sign-in) never detaches it.
func TestASignInHandoffDetachesTheLocalWebViewAndStaysOnTheCast(t *testing.T) {
	native := &fakeNative{ready: true}
	s, v := nativeStore(t, "https://github.com/login", native)
	render := func() {
		native.shown = nil
		ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
	}
	render()
	if len(native.shown) == 0 {
		t.Fatal("the card did not render locally to start")
	}
	// An agent handoff is not a sign-in: the card stays local.
	s.applySigninHandoffs([]byte(`[{"cardId":"c1","kind":"agent"}]`))
	render()
	if len(native.shown) == 0 {
		t.Fatal("an agent handoff wrongly detached the local web view")
	}
	// The sign-in handoff opens: the local web view detaches, the card is on the cast.
	s.applySigninHandoffs([]byte(`[{"cardId":"c1","kind":"signin"}]`))
	render()
	if len(native.shown) != 0 {
		t.Fatalf("the local web view was not detached when the sign-in handoff opened: %+v", native.shown)
	}
	// Hand back (the stream's list is empty again): the card STAYS on the cast,
	// never switched back to a local render that could fetch the new session.
	s.applySigninHandoffs([]byte(`[]`))
	render()
	if len(native.shown) != 0 {
		t.Fatalf("a desktop-session-only card was switched back to a local render after hand-back: %+v", native.shown)
	}
}

// Reconnect / restart: the /api/workspace snapshot carries signinHandoff on a
// desktop-session-only card (the mark is persistent on the Mac), so the card
// comes back on the cast with no live handoff event at all.
func TestADesktopSessionCardFromTheSnapshotStaysOnTheCast(t *testing.T) {
	native := &fakeNative{ready: true}
	s, v := nativeStore(t, "https://github.com/login", native)
	s.Workspace.Nodes[len(s.Workspace.Nodes)-1].SigninHandoff = true // as the snapshot delivers it
	ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
	if len(native.shown) != 0 {
		t.Fatalf("a desktop-session-only card from the snapshot rendered locally: %+v", native.shown)
	}
}

func TestALinkThePersonFollowsBecomesTheCardsPage(t *testing.T) {
	native := &fakeNative{ready: true}
	s, v := nativeStore(t, "https://docs.example/start", native)
	ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
	native.shown[0].Navigated("https://docs.example/next")
	if card := s.itemCard("c1"); card.URL != "https://docs.example/next" {
		t.Fatalf("the card is still on %s", card.URL)
	}
	deadline := time.Now().Add(2 * time.Second)
	for len(s.src.(*cookieSource).patches()) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if p := s.src.(*cookieSource).patches(); len(p) != 1 || p[0]["url"] != "https://docs.example/next" {
		t.Fatalf("Chrome was not told: %+v", p)
	}
}

func TestACursorOnANamedRowFollowsTheRowTheWebViewLaysOut(t *testing.T) {
	held := withSignal(nil, sig("q", "fill", 900, 200, map[string]any{
		"label": "L5 · Fix the login", "own": true,
		"box": map[string]float64{"x": 40, "y": 180, "width": 920, "height": 40},
	}), t0)
	plain := withSignal(nil, sig("a", "click", 100, 100, nil), t0)
	list := append(held, plain...)
	if list[0].Target != "L5 · Fix the login" {
		t.Fatalf("target: %q", list[0].Target)
	}
	// The web view has scrolled: the row is 300 px further down, in an 800×600 viewport.
	out := onNativePage(list, map[string]NativeRect{"L5 · Fix the login": {X: 32, Y: 480, W: 736, H: 32}}, 800, 600)
	q := out[0]
	if q.Box == nil || !nearF(q.Box.Y, 0.8) || !nearF(q.Box.X, 0.04) || !nearF(q.Box.W, 0.92) {
		t.Fatalf("box: %+v", q.Box)
	}
	if !nearF(q.Y, 0.4+(0.8-0.36)) || !nearF(q.X, 0.9) {
		t.Fatalf("the point moved with its row: %v,%v", q.X, q.Y)
	}
	if out[1].X != plain[0].X || out[1].Y != plain[0].Y {
		t.Fatal("a cursor on no named row moved")
	}
	if list[0].Box.Y != 0.36 {
		t.Fatal("the stored cursor was changed")
	}
	// A row the web view does not have (another page): no outline, the point stays.
	gone := onNativePage(held, map[string]NativeRect{}, 800, 600)
	if gone[0].Box != nil || gone[0].Y != held[0].Y {
		t.Fatalf("missing row: %+v", gone[0])
	}
}

func TestCursorsAreDrawnOverTheWebView(t *testing.T) {
	native := &fakeNative{ready: true, vw: cursorPageW, vh: cursorPageH,
		rects: map[string]NativeRect{"L5 · Fix the login": {X: 40, Y: 500, W: 1100, H: 40}}}
	s, v := nativeStore(t, "https://docs.example/board", native)
	s.Activity = map[string]Activity{"quinn": {Phase: "working"}}
	s.applyUseSignal([]byte(signalJSON("quinn", "fill", 960, 400,
		`,"box":{"x":40,"y":380,"width":1100,"height":40},"label":"L5 · Fix the login","own":true`)), time.Now().Add(-time.Second))
	img := ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", cursorPageW, cursorPageH) }, cursorPageW, cursorPageH, 1)
	keepShot(t, "native-webview-cursor", img)
	if len(native.asked) == 0 || native.asked[0] != "L5 · Fix the login" {
		t.Fatalf("the row was not asked for: %v", native.asked)
	}
	ink := cursorInk(s.use.cursors["c1"][0].Hue)
	// The outline is on the row where the web view has it (y 500), not where Chrome had it (380).
	if !inkNear(img, ink, 39, 520, 1) {
		t.Error("the row in the web view is not outlined")
	}
	if inkNear(img, ink, 39, 400, 1) {
		t.Error("Chrome's row is outlined over the web view")
	}
}

// A hold on the web view stands on its row as the web view measures it, found
// by the row's id (a long label with emoji is cut differently by the page and
// the daemon), and nowhere while that row is not measured.
func TestAHoldStandsOnlyOnTheRowTheWebViewMeasured(t *testing.T) {
	long := "L12 · " + strings.Repeat("🚀 ship the build ", 6)
	hold := agentCursor{Agent: "quinn", Hue: hueOf("quinn")}.parkedOn(boardHold{X: 0.5, Y: 0.3, Box: fracBox{X: 0.03, Y: 0.28, W: 0.9, H: 0.05}, Label: long[:60], Line: "L12"})
	if nativeKey(hold) != "line:L12" {
		t.Fatalf("asked by %q", nativeKey(hold))
	}
	if got := onNativePage([]agentCursor{hold}, nil, 800, 600); len(got) != 0 {
		t.Fatalf("drawn before its row was measured: %+v", got)
	}
	if got := onNativePage([]agentCursor{hold}, map[string]NativeRect{long[:60]: {X: 1, Y: 1, W: 1, H: 1}}, 800, 600); len(got) != 0 {
		t.Fatal("a hold was placed by its label")
	}
	got := onNativePage([]agentCursor{hold}, map[string]NativeRect{"line:L12": {X: 24, Y: 420, W: 720, H: 36, PX: 310, PY: 438}}, 800, 600)
	if len(got) != 1 || !nearF(got[0].X, 310.0/800) || !nearF(got[0].Y, 438.0/600) || !nearF(got[0].Box.Y, 0.7) || got[0].Box.H != 0.06 {
		t.Fatalf("not on the measured row and Who cell: %+v %+v", got, got[0].Box)
	}
	// A hold with no row id (an older daemon) is not asked for by label either.
	old := agentCursor{Agent: "quinn"}.parkedOn(boardHold{Label: "L1 · x"})
	if nativeKey(old) != "" || len(onNativePage([]agentCursor{old}, map[string]NativeRect{"L1 · x": {W: 1, H: 1}}, 800, 600)) != 0 {
		t.Fatal("an id-less hold was drawn")
	}
}

// Through the store: the hold signal's line reaches the web view's ask, and
// the cursor is drawn on the web view's row, not at Chrome's box.
func TestAHoldIsDrawnOnTheWebViewsRowNotChromes(t *testing.T) {
	native := &fakeNative{ready: true}
	// The cloud copy of the sheet: it has no crew, so Cookrew still parks the holds on it
	// (the machine's own sheet draws its cursors itself: pageDrawsCursors).
	s, v := nativeStore(t, "https://note.cookrew.dev/d/team", native)
	s.Workspace.Nodes[len(s.Workspace.Nodes)-1].Name = "TODO"
	s.Activity = map[string]Activity{"quinn": {Phase: "working"}}
	s.applyUseSignal([]byte(`{"agent":"quinn","card":"c1","use":"browser","verb":"hold","at":1,"own":true,"line":"L5",`+
		`"point":{"x":580,"y":400},"viewport":{"width":1180,"height":760},"box":{"x":40,"y":380,"width":1100,"height":40},"label":"L5 · Fix the login"}`), time.Now())
	render := func() image.Image {
		return ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", cursorPageW, cursorPageH) }, cursorPageW, cursorPageH, 1)
	}
	img := render()
	ink := cursorInk(hueOf("quinn"))
	if len(native.asked) == 0 || native.asked[0] != "line:L5" {
		t.Fatalf("asked for %v", native.asked)
	}
	if inkNear(img, ink, 39, 400, 1) {
		t.Fatal("drawn at Chrome's box before the web view measured the row")
	}
	native.vw, native.vh = cursorPageW, cursorPageH
	native.rects = map[string]NativeRect{"line:L5": {X: 40, Y: 560, W: 1100, H: 40, PX: 580, PY: 580}}
	img = render()
	keepShot(t, "native-hold-on-measured-row", img)
	if !inkNearLoose(img, ink, 41, 580, 2) || inkNear(img, ink, 39, 400, 1) {
		t.Fatal("the hold is not on the web view's row")
	}
}
