package app

import (
	"context"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// toldVia is the address a test says its line has. A view's goroutines ask for it (its report, its
// watch of the line) beside the test that changes it.
type toldVia struct{ v atomic.Value }

func (t *toldVia) set(via string) { t.v.Store(via) }

func (t *toldVia) String() string {
	via, _ := t.v.Load().(string)
	return via
}

type toldLine struct {
	sharpLine
	via  *toldVia
	trip time.Duration
}

func (l toldLine) Via() string              { return l.via.String() }
func (l toldLine) RoundTrip() time.Duration { return l.trip }

type toldMac struct {
	*sharpMac
	via  *toldVia
	held string
}

func (m toldMac) Held() string { return m.held }

func (m toldMac) OpenCast(id string, h source.CastHandlers) source.CastLine {
	m.sharpMac.OpenCast(id, h)
	return toldLine{sharpLine{m.sharpMac}, m.via, 45 * time.Millisecond}
}

// markShot keeps a picture of the page in COOKREW_MARK_SHOTS, for the eyes.
func markShot(t *testing.T, tt *ui.Tester, name string) {
	dir := os.Getenv("COOKREW_MARK_SHOTS")
	if dir == "" {
		return
	}
	tt.SetScale(2)
	f, err := os.Create(filepath.Join(dir, name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	png.Encode(f, tt.Image())
}

// markPage is a page with a head and lines of words, light or dark.
func markPage(w, h int, dark bool) *image.RGBA {
	return ui.Render(func(c *ui.Context) {
		paper, ink := ui.RGB(255, 255, 255), ui.RGB(30, 30, 34)
		if dark {
			paper, ink = ui.RGB(18, 18, 22), ui.RGB(226, 226, 232)
		}
		ui.Column(c).Size(float32(w), float32(h)).Background(paper).Padding(16).Gap(12).Children(func() {
			ui.Row(c).Justify(ui.SpaceBetween).Children(func() {
				ui.Text(c, "Release notes").FontSize(22).FontWeight(700).TextColor(ink)
				ui.Text(c, "☰").FontSize(22).TextColor(ink)
			})
			for range 14 {
				ui.Text(c, "What changed since the last version, and why it matters to you").FontSize(15).TextColor(ink).Wrap()
			}
		})
	}, w, h, 1)
}

func (m toldMac) Via() string { return m.via.String() }

// The corner of a page watched from afar and the header's badge tell one line, the session's own,
// on every way in: the dot alone, the word for a while when the line changes, the whole of it when
// pressed, until the page is or 8 s have gone. This Mac's own window tells none.
func TestTheLiveDotTellsTheLine(t *testing.T) {
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		s := sw.s
		var via toldVia
		mac := toldMac{&sharpMac{Source: s.src, far: sw.kind != sourceOwn}, &via, ""}
		s.src, s.Link = mac, "live"
		const w, h = 368, 560
		var slot *castView
		v := s.openCastAt(&slot, "rr-browser", "", nil)
		t.Cleanup(func() { closeCastAt(&slot) })
		mac.h.OnOpen()
		mac.h.OnMessage(map[string]any{"t": "ready", "w": float64(w), "h": float64(h), "revision": 1.0})
		mac.h.OnMessage(map[string]any{"t": "viewport-state", "width": float64(w), "height": float64(h), "revision": 1.0})
		mac.h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "w": float64(w), "h": float64(h), "$picture": markPage(w, h, false), "revision": 1.0})
		sw.settle()
		if v.frame == nil {
			t.Fatal("no picture")
		}
		v.native = nil // the picture is what is watched here, on a phone with a web view of its own too
		tt := ui.NewTester(func(c *ui.Context) { v.view(c, InkOf(s.Skin, false), "page", w, h) }, w, h)
		has := func(label string) bool { _, ok := tt.Find(label); return ok }
		says := func(words string) bool { return slices.Contains(tt.Texts(), words) }
		if !mac.far {
			if has("Connection: RELAY") || s.PathRelayed {
				t.Fatal("this Mac's own window tells a line")
			}
			return
		}
		if !has("Connection: RELAY") || says("RELAY") {
			t.Fatalf("a new view shows more than its dot, or none: %q", tt.Texts())
		}
		for _, step := range []struct{ via, word string }{
			{"192.168.1.20", "LAN"}, {"100.101.102.103", "TAILNET"}, {"direct:stun", "STUN"}, {"turn:node-1", "TURN"}, {"unknown", "RELAY"}, {"192.168.1.20", "LAN"},
		} {
			via.set(step.via) // the session moved
			tt.Frame()
			if !has("Connection: "+step.word) || !says(step.word) {
				t.Fatalf("on %q the corner says %q", step.via, tt.Texts())
			}
			if badge := s.pathView(); badge.word != step.word || badge.sentence != p7PathSentences[step.word] {
				t.Fatalf("on %q the header says %+v", step.via, badge)
			}
			tt.Advance(castMarkWordFor + time.Second)
			if says(step.word) {
				t.Fatalf("%s stays", step.word)
			}
		}

		// A view opened again because the line moved knows the line it was on, and so says the move.
		next := s.openCastAt(&slot, "rr-browser", "", v)
		if next.mark.word != "LAN" {
			t.Fatalf("the view opened again forgot the line: %+v", next.mark)
		}
		slot = v

		full := func() bool { return says("Direct over this Wi-Fi.") && says("JPEG · still · 45 ms") }
		reached := func(kinds ...string) bool {
			mac.mu.Lock()
			defer mac.mu.Unlock()
			for _, m := range mac.sent {
				if kind, _ := m["t"].(string); slices.Contains(kinds, kind) {
					return true
				}
			}
			return false
		}
		tt.ClickAt(w-12, 12)
		if !full() {
			t.Fatalf("pressed, the corner says %q", tt.Texts())
		}
		tt.UsePointer(ui.PointerTouch, 0)
		tt.TouchDown(1, w-12, 12)
		tt.FingerDown(w-12, 12)
		tt.TouchUp(1, w-12, 12)
		tt.FingerUp(w-12, 12)
		if full() {
			t.Fatal("pressed again, it stays")
		}
		if reached("down", "touchstart") {
			t.Fatal("a press on the corner reached the page")
		}
		tt.UsePointer(ui.PointerMouse, 0)
		tt.ClickAt(w-12, 12)
		tt.Advance(castMarkPlateFor + time.Second)
		if full() {
			t.Fatal("it does not close by itself")
		}
		tt.ClickAt(w-12, 12)
		tt.ClickAt(60, 400)
		if full() || !reached("down", "touchstart") {
			t.Fatalf("a press on the page: closed %v, reached the page %v", !full(), reached("down", "touchstart"))
		}
	})
}

// Why a session is still on the relay is said in Connection and on the corner's plate, on every way
// in, in the app's own sentence for it; a reason with no sentence keeps the plain one, and a direct
// line has none.
func TestConnectionSaysWhyItIsOnTheRelay(t *testing.T) {
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		s := sw.s
		if sw.kind == sourceOwn {
			return // it wears no badge
		}
		var via toldVia
		for _, held := range []string{"old-mac", "unproved", "unpaired", "sealing", "ice", "", "something new"} {
			s.src, s.Link = toldMac{&sharpMac{Source: s.src, far: true}, &via, held}, "live"
			want, known := p7HeldSentences[held]
			if !known {
				want = p7PathSentences["RELAY"]
			}
			if got := s.pathView(); got.word != "RELAY" || got.sentence != want {
				t.Errorf("held %q: %q %q", held, got.word, got.sentence)
			}
			tt := ui.NewTester(func(c *ui.Context) { s.p7PathOpen = true; s.p7PathSheet(c, InkOf(s.Skin, false), 1180, 760) }, 1180, 760)
			if !slices.Contains(tt.Texts(), want) {
				t.Errorf("held %q: the sheet says %q", held, tt.Texts())
			}
		}
		via.set("192.168.1.20")
		s.src = toldMac{&sharpMac{Source: s.src, far: true}, &via, "ice"}
		if got := s.pathView(); got.sentence != p7PathSentences["LAN"] {
			t.Errorf("on a direct line: %q", got.sentence)
		}
		s.p7PathOpen = false
	})
}

// A machine whose session moves to a direct line has its window drawn again by itself, and its
// round trip is the one timed on the line it rides.
func TestTheBadgeFollowsTheLine(t *testing.T) {
	prev := pathLook
	pathLook = 5 * time.Millisecond
	t.Cleanup(func() { pathLook = prev })
	var via atomic.Value
	via.Store("")
	src := movedSource{via: &via}
	ctx, cancel := context.WithCancel(context.Background())
	drawn := make(chan struct{}, 8)
	done := make(chan struct{})
	go func() {
		followPath(ctx, src, func(func()) { drawn <- struct{}{} })
		close(done)
	}()
	t.Cleanup(func() { cancel(); <-done })
	time.Sleep(50 * time.Millisecond)
	if len(drawn) != 0 {
		t.Fatal("drawn again on the same line")
	}
	via.Store("192.168.1.20")
	select {
	case <-drawn:
	case <-time.After(testSlow * 2 * time.Second):
		t.Fatal("the move was not drawn")
	}

	s := &Store{src: src, PathRelayed: true, Link: "live"}
	var at toldVia
	at.set("192.168.1.20")
	s.cast = &castView{line: toldLine{via: &at, trip: 45 * time.Millisecond}}
	if got := s.pathView().latencyMs; got == nil || *got != 45 {
		t.Fatalf("round trip %v", got)
	}
	s.cast = nil
	if got := s.pathView().latencyMs; got == nil || *got != 45 {
		t.Fatalf("with the view closed, round trip %v", got)
	}
	via.Store("")
	if got := s.pathView().latencyMs; got != nil {
		t.Fatalf("the direct line's round trip said of the relay: %v", *got)
	}
}

type movedSource struct {
	source.Source
	via *atomic.Value
}

func (m movedSource) Held() string { return "" }

func (m movedSource) Via() string { return m.via.Load().(string) }

func TestTheLinesNumbers(t *testing.T) {
	for _, c := range []struct {
		h264 bool
		fps  float64
		trip time.Duration
		want string
	}{
		{true, 14.4, 45 * time.Millisecond, "H.264 · 14 fps · 45 ms"},
		{false, 0, 0, "JPEG · still"},
		{true, 0.5, 700 * time.Millisecond, "H.264 · still · 700 ms"},
	} {
		if got := castNumbers(c.h264, c.fps, c.trip); got != c.want {
			t.Errorf("%+v says %q", c, got)
		}
	}
	m := newCastMeter(0)
	for i := range 30 {
		m.frame(i+1, 100, true, float64(i*100))
		m.paint(i+1, float64(i*100))
	}
	if h264, fps := m.now(2900); !h264 || fps != 10 {
		t.Errorf("ten a second read as %v", fps)
	}
	if _, fps := m.now(9000); fps != 0 {
		t.Errorf("a still page reads as %v a second", fps)
	}
}

// The states for the eyes (COOKREW_MARK_SHOTS=<folder>): the corner, and the header beside a direct line.
func TestTheLiveDotsPictures(t *testing.T) {
	if os.Getenv("COOKREW_MARK_SHOTS") == "" {
		t.Skip("COOKREW_MARK_SHOTS=<folder> to draw them")
	}
	for name, line := range map[string]string{"relay": "", "lan": "192.168.1.20", "tailnet": "100.101.102.103", "turn": "turn:node-1"} {
		for _, dark := range []bool{false, true} {
			var via toldVia
			via.set("direct:stun")
			s, _ := nativeStore(t, "https://docs.example/start", nil)
			mac := toldMac{&sharpMac{Source: s.src, far: true}, &via, ""}
			s.src, s.Link, s.PathRelayed = mac, "live", true
			v := s.openCast("c1", "", nil)
			mac.h.OnOpen()
			mac.h.OnMessage(map[string]any{"t": "ready", "w": 368.0, "h": 320.0, "revision": 1.0})
			for i := range 24 {
				mac.h.OnMessage(map[string]any{"t": "frame", "seq": float64(i + 1), "w": 368.0, "h": 320.0, "$picture": markPage(368, 320, dark), "revision": 1.0})
			}
			v.meter.h264 = true
			tt := ui.NewTester(func(c *ui.Context) { v.view(c, InkOf(s.Skin, false), "page", 368, 320) }, 368, 320)
			look := name + map[bool]string{false: "-light", true: "-dark"}[dark]
			via.set(line)
			tt.Frame()
			markShot(t, tt, look+"-1-moved")
			tt.Advance(castMarkWordFor + time.Second)
			markShot(t, tt, look+"-2-rest")
			tt.ClickAt(356, 12)
			markShot(t, tt, look+"-3-pressed")
			s.closeCast()
		}
	}
	for _, w := range []int{1180, 390} {
		kind := map[int]string{1180: sourceConsole, 390: sourcePhone}[w]
		sw := newSourceWorld(t, kind, w)
		var via toldVia
		via.set("192.168.1.20")
		sw.s.src, sw.s.Link = toldMac{&sharpMac{Source: sw.s.src, far: true}, &via, ""}, "live"
		sw.settle()
		markShot(t, sw.tt, fmt.Sprintf("header-lan-%d", w))
		sw.s.moreOpen = true
		sw.settle()
		markShot(t, sw.tt, fmt.Sprintf("header-lan-%d-more", w))
		sw.s.openConnection()
		sw.s.pathTrip = pathTrip{via.String(), 12}
		sw.settle()
		markShot(t, sw.tt, fmt.Sprintf("header-lan-%d-connection", w))
		via.set("")
		for _, held := range []string{"ice", "unpaired", "sealing"} {
			sw.s.src = toldMac{&sharpMac{Source: sw.s.src, far: true}, &via, held}
			sw.settle()
			markShot(t, sw.tt, fmt.Sprintf("header-held-%s-%d", held, w))
		}
	}
}

type tellingRoad struct{ http.RoundTripper }

func (tellingRoad) ViaOf(string) string  { return "direct:stun" }
func (tellingRoad) HeldOf(string) string { return "ice" }

// The console's own wrap on the relay passes both of its words on.
func TestTheConsolesRoadTellsOfItsLine(t *testing.T) {
	c := api.NewConsole(func() string { return "key" })
	c.HTTP = &http.Client{Transport: keyWatch{tellingRoad{}, func() {}}}
	c.Enter(api.Scope{Base: "http://127.0.0.1:9"})
	src := &source.Remote{API: c}
	if src.Via() != "direct:stun" || src.Held() != "ice" {
		t.Fatalf("via %q, held %q", src.Via(), src.Held())
	}
}
