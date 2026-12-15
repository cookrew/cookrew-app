package app

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE BROWSER CARD'S FULL VIEW, AS THE MAC'S CAST BEHAVES (owner 2026-12-02
// 21:59: "the full view can't be used"). Three things the real cookrewd does that
// the old fake never did, each of which left the desktop's page dead:
//
//   - an offer made before the viewer is attached to a page is dropped
//     (cast-viewer.ts · onMessage: no instance, nothing) — a cold engine attaches
//     seconds after the port opens;
//   - a line is attached to the tab in FRONT when it is opened, and keeps
//     painting that page (the renderer opens one stream per tab);
//   - the Mac ends a card's lines when its page is replaced, and expects each
//     viewer to dial again (browser-cast-ipc.ts · drop).
//
// p2MacCasts is a desktop with that cast; p2MacLine one stream of it.
type p2MacCasts struct {
	*accountSource
	// painting keeps frames in the order they were made, as the Mac's port does:
	// two paints racing must not deliver the older one last.
	painting sync.Mutex
	mu       sync.Mutex
	front    string // the tab in front, as the card says (node:update)
	lines    []*p2MacLine
	sent     []map[string]any
}

type p2MacLine struct {
	mac      *p2MacCasts
	h        source.CastHandlers
	tab      string // the page it was attached to
	attached bool
	w, h2    int
	rev      int
	seq      int
	closed   bool
}

// The page of each tab is a colour: the first's blue, the second's orange.
var p2TabColour = map[string]color.RGBA{"tab-a": {30, 90, 200, 255}, "tab-b": {230, 120, 20, 255}}

func (m *p2MacCasts) OpenCast(id string, h source.CastHandlers) source.CastLine {
	m.mu.Lock()
	l := &p2MacLine{mac: m, h: h, tab: m.front, w: 720, h2: 560, rev: 1}
	m.lines = append(m.lines, l)
	m.mu.Unlock()
	go func() {
		h.OnOpen()
		// The engine is cold: the viewer attaches a while after the port opened.
		time.Sleep(60 * time.Millisecond)
		m.mu.Lock()
		if l.closed {
			m.mu.Unlock()
			return
		}
		l.attached = true
		m.mu.Unlock()
		h.OnMessage(map[string]any{"t": "ready", "w": 720.0, "h": 560.0, "revision": 1.0, "mobile": false})
		h.OnMessage(l.state())
		l.paint()
	}()
	return l
}

func (l *p2MacLine) state() map[string]any {
	l.mac.mu.Lock()
	defer l.mac.mu.Unlock()
	return map[string]any{"t": "viewport-state", "width": float64(l.w), "height": float64(l.h2), "revision": float64(l.rev),
		"mobile": false, "agentHeld": false, "transitioning": false, "owner": "self", "viewerCount": 1.0}
}

func (l *p2MacLine) paint() {
	l.mac.painting.Lock()
	defer l.mac.painting.Unlock()
	l.mac.mu.Lock()
	l.seq++
	w, h, rev, seq, tab := l.w, l.h2, l.rev, l.seq, l.tab
	l.mac.mu.Unlock()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(img, img.Bounds(), image.NewUniform(p2TabColour[tab]), image.Point{}, draw.Src)
	var b bytes.Buffer
	jpeg.Encode(&b, img, nil)
	l.h.OnMessage(map[string]any{"t": "frame", "seq": float64(seq), "jpeg": b.Bytes(), "meta": map[string]any{"revision": float64(rev)}})
}

func (l *p2MacLine) Send(msg map[string]any) {
	l.mac.mu.Lock()
	l.mac.sent = append(l.mac.sent, msg)
	adopt := msg["t"] == "viewport-offer" && l.attached && !l.closed
	if adopt {
		l.w, l.h2 = int(msg["width"].(int)), int(msg["height"].(int))
		l.rev++
	}
	l.mac.mu.Unlock()
	if adopt {
		go func() { l.h.OnMessage(l.state()); l.paint() }()
	}
}

func (l *p2MacLine) Close() {
	l.mac.mu.Lock()
	defer l.mac.mu.Unlock()
	l.closed = true
}

// drop is the Mac ending every line of the card (its page was replaced).
func (m *p2MacCasts) drop() {
	m.mu.Lock()
	var open []*p2MacLine
	for _, l := range m.lines {
		if !l.closed {
			l.closed = true
			open = append(open, l)
		}
	}
	m.mu.Unlock()
	for _, l := range open {
		l.h.OnClose()
	}
}

func (m *p2MacCasts) UpdateNode(ctx context.Context, id string, patch map[string]any) error {
	if a, ok := patch["activeTabId"].(string); ok {
		m.mu.Lock()
		m.front = a
		m.mu.Unlock()
	}
	return m.accountSource.UpdateNode(ctx, id, patch)
}

func (m *p2MacCasts) sentOf(kind string) []map[string]any {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []map[string]any
	for _, s := range m.sent {
		if s["t"] == kind {
			out = append(out, s)
		}
	}
	return out
}

func (m *p2MacCasts) openLines() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.lines)
}

func TestP2BrowserFullViewWorks(t *testing.T) {
	fx := loadFixture(t)
	// The fixture's page card, with two tabs.
	var canvas map[string]any
	if err := json.Unmarshal(fx.Canvas, &canvas); err != nil {
		t.Fatal(err)
	}
	for _, n := range canvas["nodes"].([]any) {
		node := n.(map[string]any)
		if node["id"] == "rr-browser" {
			node["tabs"] = []any{
				map[string]any{"id": "tab-a", "url": "https://example.com/", "title": "Example Domain"},
				map[string]any{"id": "tab-b", "url": "https://www.iana.org/help/example-domains", "title": "Example Domains"},
			}
			node["activeTabId"] = "tab-a"
			node["url"] = "https://example.com/"
		}
	}
	fx.Canvas, _ = json.Marshal(canvas)
	src := &p2MacCasts{accountSource: &accountSource{fx: fx}, front: "tab-a"}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{stop: StopArtifacts}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 760)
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
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// What the page shows at its centre, as the window draws it.
	centre := func() color.RGBA {
		r, ok := tt.Find("Release notes's page")
		if !ok {
			t.Fatalf("no page: %q", tt.Texts())
		}
		tt.Frame()
		img := tt.Image()
		sc := float32(img.Bounds().Dx()) / 1180
		return color.RGBAModel.Convert(img.At(int((r.X+r.W/2)*sc), int((r.Y+r.H/2)*sc))).(color.RGBA)
	}
	near := func(a, b color.RGBA) bool {
		d := func(x, y uint8) int {
			if x > y {
				return int(x - y)
			}
			return int(y - x)
		}
		return d(a.R, b.R) < 24 && d(a.G, b.G) < 24 && d(a.B, b.B) < 24
	}
	shows := func(tab string) func() bool { return func() bool { return near(centre(), p2TabColour[tab]) } }

	// Into the card, as its Shelf row or the bar's face opens it (the artifacts page is
	// gone, owner 12-15).
	poll("the workspace", func() bool { return s.Workspace != nil })
	s.openItem("rr-browser")
	// The page comes up at the view's size, and can be driven: the offer the cold
	// engine dropped is made again once the viewer is attached.
	poll("the page at the view's size", func() bool {
		v := s.cast
		return v != nil && v.canDrive() && v.w == v.asked.cols && v.h == v.asked.rows
	})
	poll("the first tab's page", shows("tab-a"))

	// A click, a wheel and typing reach the page, bound to the revision on screen.
	r, _ := tt.Find("Release notes's page")
	cx, cy := r.X+r.W/2, r.Y+r.H/2
	if runtime.GOOS == "darwin" {
		// AppKit can report a touch subtype without sending contact events.
		tt.UsePointer(ui.PointerTouch, 0)
	}
	tt.ClickAt(cx, cy)
	tt.UsePointer(ui.PointerMouse, 0)
	tt.Wheel(cx, cy, 0, 120)
	tt.Type("hi")
	tt.Frame()
	rev := s.cast.revision
	for _, kind := range []string{"down", "up", "wheel", "text"} {
		got := src.sentOf(kind)
		if len(got) == 0 {
			t.Fatalf("no %s reached the page: offers %v", kind, src.sentOf("viewport-offer"))
		}
		if got[len(got)-1]["revision"] != rev {
			t.Fatalf("%s bound to revision %v, the page is at %d", kind, got[len(got)-1]["revision"], rev)
		}
	}

	// The second tab: its own page, not the first's left on screen.
	must(tt.Click("https://www.iana.org/help/example-domains"))
	poll("the second tab's page", shows("tab-b"))

	// The Mac replaces the page and ends the line: the view dials again by itself.
	lines := src.openLines()
	src.drop()
	poll("a new line", func() bool { return src.openLines() > lines && s.cast != nil && s.cast.canDrive() })

	// Full screen and back with Esc, still on the page and live; then out of the card.
	must(tt.Click("Full screen"))
	poll("full screen, live", func() bool {
		_, ok := tt.Find("Exit full screen")
		return ok && s.cast.canDrive() && s.cast.w == s.cast.asked.cols
	})
	tt.Key(0, ui.KeyEscape)
	poll("out of full screen", func() bool { _, ok := tt.Find("Full screen"); return ok })
	if s.item != "rr-browser" {
		t.Fatal("Esc left the page too")
	}
	poll("the page again, live", func() bool { return s.cast.canDrive() && s.cast.w == s.cast.asked.cols })
	must(tt.Click("Back to artifacts"))
	poll("the artifacts again", func() bool { return s.item == "" })
}
