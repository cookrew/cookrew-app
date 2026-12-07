package app

import (
	"context"
	"image/color"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// fakeNative stands for the desktop's web views: it paints a white sheet
// where the web view would be, with what is over it, once ready.
type fakeNative struct {
	ready  bool
	shown  []NativeCard
	rects  map[string][4]float64
	vw, vh float64
	asked  []string
}

func (f *fakeNative) Show(c *ui.Context, card NativeCard, w, h, radius float32, over func()) bool {
	f.shown = append(f.shown, card)
	if !f.ready {
		return false
	}
	ui.Box(c).Size(w, h).Background(ui.RGB(0xff, 0xff, 0xff)).Children(over)
	return true
}

func (f *fakeNative) Targets(card string, labels []string) (map[string][4]float64, float64, float64) {
	f.asked = append(f.asked, labels...)
	return f.rects, f.vw, f.vh
}

// cookieSource is the desktop's source: the owner's, which carries a card's cookies.
type cookieSource struct {
	source.Source
	patched []map[string]any
}

func (cookieSource) CardCookies(context.Context, string) ([]source.CardCookie, error) {
	return nil, nil
}
func (cookieSource) SaveCardCookies(context.Context, string, []source.CardCookie) error {
	return nil
}
func (s *cookieSource) UpdateNode(_ context.Context, _ string, patch map[string]any) error {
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

func TestOnlyWebPagesOfThisMachineGoToTheWebView(t *testing.T) {
	for _, url := range []string{"screen://main", "window://Simulator?id=1", "file:///tmp/a.html", "about:blank"} {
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

func TestALinkThePersonFollowsBecomesTheCardsPage(t *testing.T) {
	native := &fakeNative{ready: true}
	s, v := nativeStore(t, "https://docs.example/start", native)
	ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
	native.shown[0].Navigated("https://docs.example/next")
	if card := s.itemCard("c1"); card.URL != "https://docs.example/next" {
		t.Fatalf("the card is still on %s", card.URL)
	}
	deadline := time.Now().Add(2 * time.Second)
	for len(s.src.(*cookieSource).patched) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if p := s.src.(*cookieSource).patched; len(p) != 1 || p[0]["url"] != "https://docs.example/next" {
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
	out := onNativePage(list, map[string][4]float64{"L5 · Fix the login": {32, 480, 736, 32}}, 800, 600)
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
	gone := onNativePage(held, map[string][4]float64{}, 800, 600)
	if gone[0].Box != nil || gone[0].Y != held[0].Y {
		t.Fatalf("missing row: %+v", gone[0])
	}
}

func TestCursorsAreDrawnOverTheWebView(t *testing.T) {
	native := &fakeNative{ready: true, vw: cursorPageW, vh: cursorPageH,
		rects: map[string][4]float64{"L5 · Fix the login": {40, 500, 1100, 40}}}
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
