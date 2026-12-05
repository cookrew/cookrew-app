package app

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// An agent acting on a card is a cursor where it acted, named and in its hue,
// until it goes quiet; an action with no place moves nobody who has none yet.
func TestAgentCursorsOnACard(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	clock := time.Unix(1_800_000_000, 0)
	useNow = func() time.Time { return clock }
	defer func() { useNow = time.Now }()
	sig := func(agent, verb string, point bool) json.RawMessage {
		m := map[string]any{"agent": agent, "card": "rr-browser", "use": "browser", "verb": verb, "at": 0}
		if point {
			m["point"] = map[string]any{"x": 300, "y": 150}
			m["viewport"] = map[string]any{"width": 1200, "height": 600}
		}
		b, _ := json.Marshal(m)
		return b
	}
	s.applyUseSignal(sig("rr-checker", "key", false))
	if got := s.cursorsOn("rr-browser"); len(got) != 0 {
		t.Fatalf("a placeless first action drew %+v", got)
	}
	s.applyUseSignal(sig("rr-planner", "fill", true))
	got := s.cursorsOn("rr-browser")
	if len(got) != 1 || got[0].name != "Planner" || got[0].fx != 0.25 || got[0].fy != 0.25 || got[0].alpha != 1 || got[0].hue != hueOf("rr-planner") {
		t.Fatalf("cursor %+v", got)
	}
	clock = clock.Add(cursorIdle + cursorReturn/2)
	if got := s.cursorsOn("rr-browser"); len(got) != 1 || got[0].alpha <= 0 || got[0].alpha >= 1 {
		t.Fatalf("a quiet cursor fades: %+v", got)
	}
	// A key wakes it where it was.
	s.applyUseSignal(sig("rr-planner", "key", false))
	if got := s.cursorsOn("rr-browser"); len(got) != 1 || got[0].alpha != 1 || got[0].fx != 0.25 {
		t.Fatalf("a key moved or left it: %+v", got)
	}
	clock = clock.Add(cursorIdle + cursorReturn)
	if got := s.cursorsOn("rr-browser"); len(got) != 0 {
		t.Fatalf("a gone cursor stays: %+v", got)
	}
	if got := s.cursorsOn("rr-note"); got != nil {
		t.Fatalf("another card's cursors: %+v", got)
	}
}

func TestHslColorIsCSS(t *testing.T) {
	// hsl(200 70% 45%): C 0.63, X 0.42, m 0.135 -> rgb(34, 142, 195).
	if got := hslColor(200, 0.7, 0.45); got != ui.RGB(34, 142, 195) {
		t.Errorf("hsl(200 70%% 45%%) = %v", got)
	}
}

// The cursors are painted on the rail's page where the agents acted: the
// arrow's ink is the agent's hue, inside the frame's letterbox.
func TestAgentCursorsPaintOnTheRailPage(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	const w, h = 1440, 900
	tt := ui.NewTester(s.View, w, h)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	v := s.cast
	if v == nil {
		t.Fatal("the rail opened no stream")
	}
	// A live frame of a 1200x600 page, as the cast gives it.
	page := image.NewRGBA(image.Rect(0, 0, 1200, 600))
	draw.Draw(page, page.Bounds(), &image.Uniform{color.RGBA{250, 248, 241, 255}}, image.Point{}, draw.Src)
	var buf bytes.Buffer
	if err := png.Encode(&buf, page); err != nil {
		t.Fatal(err)
	}
	img, err := ui.DecodeImage(buf.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	v.frame, v.frameW, v.frameH, v.w, v.h, v.open = img, 1200, 600, 1200, 600, true
	signal := func(agent string, x, y float64) json.RawMessage {
		b, _ := json.Marshal(map[string]any{"agent": agent, "card": "rr-browser", "use": "browser", "verb": "fill",
			"point": map[string]any{"x": x, "y": y}, "viewport": map[string]any{"width": 1200, "height": 600}, "at": 0})
		return b
	}
	s.applyUseSignal(signal("rr-planner", 300, 150))
	s.applyUseSignal(signal("rr-reviewer", 900, 450))
	tt.Frame()
	if !tt.HasText("Planner") || !tt.HasText("Reviewer") {
		t.Fatalf("no names: %q", tt.Texts())
	}
	rw := s.todoRailW(w)
	body := float64(h) - float64(s.headH()) - float64(todoRailHeadH)
	fw := rw
	fh := 600 * fw / 1200
	if fh > body {
		fh, fw = body, 1200*body/600
	}
	fx := (w - rw) + (rw-fw)/2
	fy := float64(s.headH()) + float64(todoRailHeadH) + (body-fh)/2
	// Inside the arrow: 3 right of its edge, 8 under the tip.
	x, y := int(fx+0.25*fw)+3, int(fy+0.25*fh)+8
	got := tt.Image().RGBAAt(x, y)
	want := hslColor(float64(hueOf("rr-planner")), 0.7, 0.45)
	near := func(a, b uint8) bool { d := int(a) - int(b); return d > -24 && d < 24 }
	if !near(got.R, want.R) || !near(got.G, want.G) || !near(got.B, want.B) {
		t.Errorf("at %d,%d the page is %v, not Planner's cursor %v", x, y, got, want)
	}
	if os.Getenv("TODO_RAIL_SHOTS") != "" {
		writePNG(t, "/tmp/todo-rail-shots/3-cursors.png", tt.Image())
	}
}
