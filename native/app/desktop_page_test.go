package app

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The desktop's page at the display's own scale (desktop_page.go): the view
// asks the card's Chrome for its screen's scale, and draws the frame it gets
// pixel for pixel. Measured before (native/tools/castbench): a 1x frame
// stretched over a 2x screen was 21.7 dB from Chrome's own rendering, 11% of
// its pixels visibly off; the 2x frame 29 dB, 3%.

var (
	stripeInk   = color.RGBA{20, 30, 60, 255}
	stripePaper = color.RGBA{250, 248, 244, 255}
)

// dnpSource is a card's Chrome that draws its page at whatever scale the view
// offers: rows of one device pixel, ink and paper in turn. Stretched by any
// amount, they blur; drawn as they are, every row of the screen is one of the two.
type dnpSource struct{ *accountSource }

func (d dnpSource) OpenCast(id string, h source.CastHandlers) source.CastLine {
	line := &dnpLine{a: d.accountSource, h: h}
	go func() {
		h.OnOpen()
		h.OnMessage(map[string]any{"t": "ready", "w": 800.0, "h": 600.0, "revision": 3.0, "mobile": false})
	}()
	return line
}

type dnpLine struct {
	a   *accountSource
	h   source.CastHandlers
	seq float64
	rev float64
}

func (l *dnpLine) Send(m map[string]any) {
	l.a.mu.Lock()
	l.a.sentCast = append(l.a.sentCast, m)
	l.a.mu.Unlock()
	if m["t"] != "viewport-offer" {
		return
	}
	w, h := int(m["width"].(int)), int(m["height"].(int))
	scale := 1
	if s, ok := m["scale"].(float64); ok {
		scale = int(s)
	}
	l.rev++
	l.seq++
	rev, seq := 3+l.rev, l.seq
	go func() {
		l.h.OnMessage(map[string]any{"t": "viewport-state", "width": float64(w), "height": float64(h), "revision": rev, "mobile": false, "agentHeld": false, "transitioning": false, "owner": "self", "viewerCount": 1.0})
		img := image.NewRGBA(image.Rect(0, 0, w*scale, h*scale))
		for y := range h * scale {
			c := stripePaper
			if y%2 == 0 {
				c = stripeInk
			}
			for x := range w * scale {
				img.SetRGBA(x, y, c)
			}
		}
		var b bytes.Buffer
		png.Encode(&b, img)
		l.h.OnMessage(map[string]any{"t": "frame", "seq": seq, "jpeg": b.Bytes(), "meta": map[string]any{
			"revision": rev, "deviceWidth": float64(w), "deviceHeight": float64(h), "displayScale": float64(scale), "pageScaleFactor": 1.0,
		}})
	}()
}

func (l *dnpLine) Close() {}

func (a *accountSource) sent(t string) []map[string]any {
	a.mu.Lock()
	defer a.mu.Unlock()
	var out []map[string]any
	for _, m := range a.sentCast {
		if m["t"] == t {
			out = append(out, m)
		}
	}
	return out
}

// dnpPage opens a browser card's page in a 2x window and waits for its frame
// to be the one its viewport offer asked for.
func dnpPage(t *testing.T, scale func() float64) (*Store, *ui.Tester, dnpSource, ui.Rect, func(string, func() bool)) {
	t.Helper()
	src := dnpSource{&accountSource{fx: loadFixture(t)}}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second*testSlow)
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	s := &Store{stop: StopArtifacts, PageScale: scale}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetScale(2)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(10 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	poll("the artifacts", func() bool { return s.Workspace != nil })
	id := ""
	for _, n := range s.Workspace.Nodes {
		if n.Kind == "browser" && len(n.Tabs) < 2 {
			id = n.ID
			break
		}
	}
	if id == "" {
		t.Fatal("no browser on the fixture")
	}
	s.openItem(id)
	poll("the offered frame", func() bool {
		v := s.cast
		return v != nil && v.id == id && v.frame != nil && v.frameRev == v.revision && v.hasRev && v.revision > 3 && v.w == v.asked.cols
	})
	r, ok := tt.Find(s.itemCard(id).Name + "'s page")
	if !ok {
		t.Fatalf("no page: %q", tt.Texts())
	}
	tt.Frame()
	return s, tt, src, r, poll
}

// rowsAsDrawn says, for the device rows down the middle of the page, whether
// each is one of the two stripes exactly, and whether they alternate.
func rowsAsDrawn(tt *ui.Tester, r ui.Rect) (exact, alternate int, rows int) {
	img := tt.Image()
	x := int((r.X + r.W/2) * 2)
	y0, y1 := int((r.Y+40)*2), int((r.Y+r.H-40)*2)
	var prev color.RGBA
	for y := y0; y < y1; y++ {
		c := img.RGBAAt(x, y)
		if c == stripeInk || c == stripePaper {
			exact++
		}
		if y > y0 && c != prev {
			alternate++
		}
		prev = c
		rows++
	}
	return exact, alternate, rows
}

func TestDesktopPageIsChromesOwnPixelsOnA2xScreen(t *testing.T) {
	s, tt, src, r, _ := dnpPage(t, func() float64 { return 2 })
	offers := src.sent("viewport-offer")
	last := offers[len(offers)-1]
	if last["scale"] != 2.0 {
		t.Fatalf("the view did not ask for its screen's scale: %v", last)
	}
	if fw, _ := s.cast.frameW, s.cast.frameH; int(fw) != 2*s.cast.w {
		t.Fatalf("frame %v px for a %d px page", fw, s.cast.w)
	}
	exact, alternate, rows := rowsAsDrawn(tt, r)
	// Every device row is a row of the frame: one stripe or the other, never a blend.
	if exact != rows || alternate != rows-1 {
		t.Fatalf("of %d device rows, %d were a stripe's own colour and %d changed: the frame was resampled", rows, exact, alternate)
	}
}

func TestDesktopPageOffIsTheStretchedPageAsBefore(t *testing.T) {
	_, tt, src, r, _ := dnpPage(t, nil)
	for _, m := range src.sent("viewport-offer") {
		if _, ok := m["scale"]; ok {
			t.Fatalf("a view with no desktop page asked for a scale: %v", m)
		}
	}
	_, alternate, rows := rowsAsDrawn(tt, r)
	// A 1x frame on a 2x screen: each of its rows covers two of the screen's.
	if alternate > rows*3/4 {
		t.Fatalf("%d of %d device rows changed: the 1x frame was not stretched as before", alternate, rows)
	}
}

func TestDesktopPageSwitchedOffInTheMenu(t *testing.T) {
	s := &Store{PageScale: func() float64 { return 2 }}
	if s.desktopPageScale() != 2 {
		t.Fatal("on by default on the desktop")
	}
	s.shell.pageOff = true
	if s.desktopPageScale() != 0 {
		t.Fatal("the ⋯ switch did not turn it off")
	}
	s.shell.pageOff = false
	s.PageScale = func() float64 { return 1 }
	if s.desktopPageScale() != 0 {
		t.Fatal("a 1x screen has nothing to gain: no scale asked")
	}
	s.PageScale = func() float64 { return 5 }
	if s.desktopPageScale() != 3 {
		t.Fatalf("held to the most a card's Chrome renders: %v", s.desktopPageScale())
	}
}

// ⋯ → Sharp browser pages: the desktop's own switch, kept for this device; the
// open page is dialled again and asks for no scale, as before this change.
func TestDesktopPageMenuSwitch(t *testing.T) {
	s, tt, src, _, poll := dnpPage(t, func() float64 { return 2 })
	prefs := t.TempDir() + "/shell-prefs.json"
	s.KeepShellPrefsAt(prefs)
	s.openMore()
	tt.Frame()
	must(t, tt.Click("Sharp browser pages on"))
	tt.Frame()
	if !s.shell.pageOff {
		t.Fatal("the switch did not turn the desktop page off")
	}
	src.mu.Lock()
	src.sentCast = nil
	src.mu.Unlock()
	poll("the page again", func() bool {
		v := s.cast
		return v != nil && v.pix == nil && len(src.sent("viewport-offer")) > 0
	})
	for _, m := range src.sent("viewport-offer") {
		if _, ok := m["scale"]; ok {
			t.Fatalf("switched off, the page still asked for a scale: %v", m)
		}
	}
	again := &Store{PageScale: func() float64 { return 2 }}
	again.KeepShellPrefsAt(prefs)
	if again.desktopPageScale() != 0 {
		t.Fatal("the switch was not kept for the next launch")
	}
	// No desktop page, no row: the console's and the phone's menu is as it was.
	plain := &Store{}
	if plain.desktopPageScale() != 0 {
		t.Fatal("a store with no screen asked for a scale")
	}
}

// What is done on the page lands where it was done: a click in the page's
// middle is the frame's middle, in the frame's own (2x) pixels, and typing goes in.
func TestDesktopPageClickAndTypeReachThePage(t *testing.T) {
	s, tt, src, r, poll := dnpPage(t, func() float64 { return 2 })
	v := s.cast
	tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	downs := src.sent("down")
	if len(downs) == 0 {
		t.Fatal("the click never reached the page")
	}
	d := downs[len(downs)-1]
	x, y := d["x"].(float64), d["y"].(float64)
	if dx, dy := x-float64(v.frameW)/2, y-float64(v.frameH)/2; dx*dx > 4 || dy*dy > 4 {
		t.Fatalf("the middle of the page went to (%v, %v) of a %v×%v frame", x, y, v.frameW, v.frameH)
	}
	tt.Type("hi")
	poll("the typing", func() bool { return len(src.sent("text")) > 0 })
}

// Frames decode two at a time: a frame that finishes after a newer one has
// been shown is passed over, and every frame is still answered (painted), or
// the Mac would hold the next ones back.
func TestDesktopPageNeverGoesBackAFrame(t *testing.T) {
	src := &accountSource{}
	line := &fakeCast{a: src}
	v := &castView{line: line, open: true, pix: &pagePix{scale: 2}}
	pic := func(seq float64, w int) (map[string]any, *image.RGBA) {
		return map[string]any{"t": "frame", "seq": seq, "meta": map[string]any{"revision": 1.0, "deviceWidth": float64(w / 2), "deviceHeight": 10.0}},
			image.NewRGBA(image.Rect(0, 0, w, 20))
	}
	m2, img2 := pic(2, 40)
	m1, img1 := pic(1, 30)
	v.takeDecoded(m2, img2)
	v.takeDecoded(m1, img1)
	if v.seq != 2 || v.frameW != 40 {
		t.Fatalf("seq %d, %v px wide: an older frame replaced a newer one", v.seq, v.frameW)
	}
	if n := len(src.sent("painted")); n != 2 {
		t.Fatalf("%d receipts for two frames", n)
	}
	m3, img3 := pic(3, 50)
	v.takeDecoded(m3, img3)
	if v.seq != 3 || v.frameW != 50 || v.pix.cssW != 25 {
		t.Fatalf("seq %d, %v px, %v css: the next frame was not shown", v.seq, v.frameW, v.pix.cssW)
	}
	// A frame that could not be decoded is passed over and answered too.
	m4, _ := pic(4, 60)
	v.takeDecoded(m4, nil)
	if v.seq != 3 || len(src.sent("painted")) != 4 {
		t.Fatalf("seq %d, %d receipts", v.seq, len(src.sent("painted")))
	}
}

// The frame at its own size when the view is that size give or take the
// viewport's rounding (browser-viewport.ts · VIEWPORT_HYSTERESIS_PX): drawn
// at 1:1, not fitted by 0.9996 (a half-pixel blur across the page).
func TestDesktopPageBoxIsTheFramesOwnSize(t *testing.T) {
	v := &castView{pix: &pagePix{scale: 2, cssW: 1100, cssH: 720}}
	if x, y, w, h := v.pageBox(1099.6, 731, 2200, 1440); w != 1100 || h != 720 || abs32(x+0.2) > 1e-3 || y != 5.5 {
		t.Fatalf("box %v,%v %v×%v", x, y, w, h)
	}
	// Mid-resize, far from the view's size: fitted, as before.
	if _, _, w, h := v.pageBox(800, 600, 2200, 1440); w != 800 || abs32(h-800*1440/2200.0) > 1e-2 {
		t.Fatalf("fitted box %v×%v", w, h)
	}
	// Without the desktop page: always fitted (the console's, the phone's).
	old := &castView{}
	if _, _, w, _ := old.pageBox(1099.6, 720, 1100, 720); w != 1099.6 {
		t.Fatalf("old box %v", w)
	}
}
