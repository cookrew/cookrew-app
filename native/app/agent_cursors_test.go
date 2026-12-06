package app

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

var t0 = time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)

// noStay: no agent is holding work, as on a card no turn backs.
func noStay(string) bool { return false }

func sig(agent, verb string, x, y float64, extra map[string]any) useSignalIn {
	m := map[string]any{"agent": agent, "card": "c1", "use": "browser", "verb": verb, "at": 1,
		"point": map[string]float64{"x": x, "y": y}, "viewport": map[string]float64{"width": 1000, "height": 500}}
	if x == -1 && y == -1 { // an action with no place
		m["point"], m["viewport"] = nil, nil
	}
	for k, v := range extra {
		m[k] = v
	}
	b, _ := json.Marshal(m)
	s, ok := parseUseSignal(b)
	if !ok {
		panic("not a signal")
	}
	return s
}

func nearF(a, b float64) bool { return math.Abs(a-b) < 1e-6 }

func TestCursorMovesEasedToWhereItActed(t *testing.T) {
	list := withSignal(nil, sig("a", "click", 100, 100, nil), t0)
	list = withSignal(list, sig("a", "fill", 500, 300, nil), t0.Add(time.Second))
	if len(list) != 1 {
		t.Fatalf("one agent, one cursor: got %d", len(list))
	}
	cur := list[0]
	if x, y := cur.drawnAt(t0.Add(time.Second)); !nearF(x, 0.1) || !nearF(y, 0.2) {
		t.Fatalf("starts where it was drawn: %v %v", x, y)
	}
	if x, _ := cur.drawnAt(t0.Add(time.Second + cursorMove/2)); x <= 0.1 || x >= 0.5 {
		t.Fatalf("mid-move between: %v", x)
	}
	if x, y := cur.drawnAt(t0.Add(time.Second + cursorMove)); !nearF(x, 0.5) || !nearF(y, 0.6) {
		t.Fatalf("lands where it acted: %v %v", x, y)
	}
	if !cur.Pressed {
		t.Fatal("a fill points: it ripples")
	}
}

func TestActionWithNoPlaceKeepsTheCursorAndMakesNone(t *testing.T) {
	if got := withSignal(nil, sig("a", "key", -1, -1, nil), t0); len(got) != 0 {
		t.Fatal("a first key makes no cursor")
	}
	list := withSignal(nil, sig("a", "click", 100, 100, nil), t0)
	list = withSignal(list, sig("a", "key", -1, -1, nil), t0.Add(time.Second))
	if !nearF(list[0].X, 0.1) || list[0].Pressed || list[0].Verb != "key" || !list[0].ActedAt.Equal(t0.Add(time.Second)) {
		t.Fatalf("a key stays put and pulses: %+v", list[0])
	}
}

func TestCursorParksDimsAndLeaves(t *testing.T) {
	list := withSignal(nil, sig("a", "click", 100, 100, nil), t0)
	for _, c := range []struct {
		after time.Duration
		want  cursorPhase
	}{{cursorDimAfter - time.Millisecond, cursorActive}, {cursorDimAfter, cursorParked}, {cursorLeaveAfter - time.Millisecond, cursorParked}, {cursorLeaveAfter, cursorGone}} {
		if got := list[0].phaseAt(t0.Add(c.after)); got != c.want {
			t.Fatalf("after %v: %v, want %v", c.after, got, c.want)
		}
	}
	if len(liveCursors(list, t0.Add(cursorLeaveAfter), noStay)) != 0 {
		t.Fatal("a cursor idle a minute has left")
	}
	// Parked, it stays on its element: no flight home (use-cursors.ts did).
	if x, y := list[0].drawnAt(t0.Add(30 * time.Second)); !nearF(x, 0.1) || !nearF(y, 0.2) {
		t.Fatalf("parked where it acted: %v %v", x, y)
	}
}

func TestAtMostEightCursorsTheIdlestGivesWay(t *testing.T) {
	var list []agentCursor
	for i := 0; i < 9; i++ {
		list = withSignal(list, sig(string(rune('a'+i)), "click", 10, 10, nil), t0.Add(time.Duration(i)*time.Second))
	}
	if len(list) != cursorsPerCard {
		t.Fatalf("%d cursors", len(list))
	}
	for _, c := range list {
		if c.Agent == "a" {
			t.Fatal("the idlest gave way")
		}
	}
}

func TestChipsThatWouldOverlapStackNewestOnTop(t *testing.T) {
	list := withSignal(nil, sig("older", "click", 100, 100, nil), t0)
	list = withSignal(list, sig("newer", "click", 104, 102, nil), t0.Add(time.Second))
	got := layoutCursors(list, func(id string) string { return id }, 1000, 500, t0.Add(2*time.Second), false, noStay)
	if len(got) != 2 || got[0].Agent != "older" || got[1].Agent != "newer" {
		t.Fatalf("oldest first, newest drawn last: %+v", got)
	}
	over := func(x, y, w, h, X, Y, W, H float64) bool { return x < X+W && X < x+w && y < Y+H && Y < y+h }
	a, b := got[0], got[1]
	if over(a.ChipX, a.ChipY, a.ChipW, chipH, b.ChipX, b.ChipY, b.ChipW, chipH) {
		t.Fatalf("the chips overlap: %+v %+v", a, b)
	}
	for _, c := range [][2]placedCursor{{a, b}, {b, a}} {
		chip, mark := c[0], c[1]
		if over(chip.ChipX, chip.ChipY, chip.ChipW, chipH, mark.PX-2, mark.PY-2, 34, 36) {
			t.Fatalf("%s's chip lies over %s's arrow and badge", chip.Agent, mark.Agent)
		}
	}
}

func TestOffTheFrameIsAnEdgeMarker(t *testing.T) {
	list := withSignal(nil, sig("a", "click", 300, 900, nil), t0)
	got := layoutCursors(list, func(string) string { return "A" }, 1000, 500, t0, false, noStay)
	if !got[0].Off || got[0].PY != 492 || got[0].PX != 300 {
		t.Fatalf("below the fold sits on the bottom edge: %+v", got[0])
	}
}

func TestElementBoxAndLabelAreCarried(t *testing.T) {
	long := "input#act-L3 \"Name: claim · done · sub…\" and more"
	list := withSignal(nil, sig("a", "fill", 600, 250, map[string]any{"box": map[string]float64{"x": 500, "y": 240, "width": 200, "height": 20}, "label": long}), t0)
	b := list[0].Box
	if b == nil || !nearF(b.X, 0.5) || !nearF(b.Y, 0.48) || !nearF(b.W, 0.2) || !nearF(b.H, 0.04) {
		t.Fatalf("box as fractions: %+v", b)
	}
	if n := len([]rune(list[0].Label)); n != cursorLabelMax {
		t.Fatalf("label cut to %d, got %d", cursorLabelMax, n)
	}
	// The next action with no box drops the old outline.
	list = withSignal(list, sig("a", "click", 10, 10, nil), t0.Add(time.Second))
	if list[0].Box != nil || list[0].Label != "" {
		t.Fatal("a new place carries only its own element")
	}
}

func TestReducedMotionLandsAtOnce(t *testing.T) {
	list := withSignal(nil, sig("a", "click", 100, 100, nil), t0)
	list = withSignal(list, sig("a", "click", 900, 400, nil), t0.Add(time.Second))
	got := layoutCursors(list, func(string) string { return "A" }, 1000, 500, t0.Add(time.Second), true, noStay)
	if !nearF(got[0].PX, 900) || !nearF(got[0].PY, 400) {
		t.Fatalf("reduced motion: %v %v", got[0].PX, got[0].PY)
	}
}

func TestOnlyBrowserCardsGetCursors(t *testing.T) {
	if _, ok := parseUseSignal([]byte(`{"agent":"a","card":"c","use":"phone","verb":"tap","point":null,"viewport":null,"at":1}`)); ok {
		t.Fatal("a phone card's tap is not a browser cursor")
	}
}

// cursorPage renders a browser card's live page (8 lines, as the board has)
// with the given signals applied a second ago, in the store's own pageView.
func cursorPage(t *testing.T, signals ...string) (*Store, image.Image, []placedCursor) {
	t.Helper()
	s := p3Store(t, StopWorkspaces)
	const W, H = 1180, 760
	pic := image.NewRGBA(image.Rect(0, 0, W, H))
	draw.Draw(pic, pic.Bounds(), image.NewUniform(color.RGBA{0xfb, 0xf8, 0xf1, 0xff}), image.Point{}, draw.Src)
	for i := 0; i < 8; i++ {
		draw.Draw(pic, image.Rect(40, 80+i*60, 1140, 120+i*60), image.NewUniform(color.RGBA{0xeb, 0xe3, 0xd3, 0xff}), image.Point{}, draw.Src)
	}
	var b bytes.Buffer
	png.Encode(&b, pic)
	frame, err := ui.DecodeImage(b.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	s.Workspace = &Workspace{}
	for id, name := range map[string]string{"atlas": "Atlas", "remy": "Remy", "quinn": "Quinn", "pike": "Pike"} {
		s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: id, Kind: "terminal", Name: name})
	}
	v := &castView{open: true, line: p3QuietLine{}, frame: frame, frameW: W, frameH: H, w: W, h: H}
	v.overlay = func(c *ui.Context, fx, fy, fw, fh float32) { s.drawCursors(c, "c1", fx, fy, fw, fh) }
	at := time.Now().Add(-time.Second) // past the move and the ripple: drawn where they acted
	for i, raw := range signals {
		s.applyUseSignal(json.RawMessage(raw), at.Add(time.Duration(i)*10*time.Millisecond))
	}
	img := ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", W, H) }, W, H, 1)
	// The layout this frame was drawn from, to check the frame against.
	placed := layoutCursors(s.use.cursors["c1"], s.cursorName, W, H, time.Now(), false, noStay)
	return s, img, placed
}

func signalJSON(agent, verb string, x, y float64, extra string) string {
	return `{"agent":"` + agent + `","card":"c1","use":"browser","verb":"` + verb + `","at":1,"point":{"x":` + ftoa(x) + `,"y":` + ftoa(y) + `},"viewport":{"width":1180,"height":760}` + extra + `}`
}

// keepShot writes the frame a test just checked; a failed test's frame is kept
// apart, so a picture of a broken run is never taken for the feature.
func keepShot(t *testing.T, name string, img image.Image) {
	t.Helper()
	dir := "/tmp/agent-cursor-shots"
	if os.MkdirAll(dir, 0o755) != nil {
		return
	}
	if t.Failed() {
		name += ".FAILED"
	}
	var out bytes.Buffer
	png.Encode(&out, img)
	os.WriteFile(filepath.Join(dir, name+".png"), out.Bytes(), 0o644)
}

// The render: three agents on one live page, two on neighbouring lines (their
// chips stack) and one with its element outlined. Every check reads the frame
// that is saved.
func TestCursorsAreDrawnOverTheLivePage(t *testing.T) {
	_, img, placed := cursorPage(t,
		signalJSON("atlas", "click", 300, 160, ""),
		signalJSON("remy", "click", 330, 168, ""),
		signalJSON("quinn", "fill", 900, 400, `,"box":{"x":760,"y":380,"width":280,"height":40},"label":"input#act-L5 \"Command for L5\""`))
	defer keepShot(t, "three-agents", img)
	if len(placed) != 3 {
		t.Fatalf("%d cursors laid out", len(placed))
	}
	for _, p := range placed {
		ink := cursorInk(p.Hue)
		// The arrow: its body just under and right of the tip.
		if !inkNear(img, ink, int(p.PX)+3, int(p.PY)+7, 3) {
			t.Errorf("%s's arrow is not drawn at %v,%v", p.Agent, p.PX, p.PY)
		}
		// The badge, and the chip where the layout put it.
		if !inkNear(img, ink, int(p.PX)+21, int(p.PY)+23, 4) {
			t.Errorf("%s's badge is not drawn", p.Agent)
		}
		if !inkNear(img, ink, int(p.ChipX)+3, int(p.ChipY)+8, 2) || !inkNear(img, ink, int(p.ChipX+p.ChipW)-5, int(p.ChipY)+8, 2) {
			t.Errorf("%s's chip is not drawn at %v,%v", p.Agent, p.ChipX, p.ChipY)
		}
	}
	// Quinn's element: its hue along the box's left and top edges.
	var q ui.Color
	for _, p := range placed {
		if p.Agent == "quinn" {
			q = cursorInk(p.Hue)
		}
	}
	if !inkNear(img, q, 759, 400, 1) || !inkNear(img, q, 800, 379, 1) {
		t.Error("the element quinn filled is not outlined")
	}
}

// An agent acting below the fold is a dot on the frame's bottom edge, with its chip.
func TestOffFrameCursorIsDrawnOnTheEdge(t *testing.T) {
	_, img, placed := cursorPage(t,
		signalJSON("atlas", "click", 300, 160, ""),
		signalJSON("pike", "click", 600, 1400, ""))
	defer keepShot(t, "edge-marker", img)
	var pike *placedCursor
	for i := range placed {
		if placed[i].Agent == "pike" {
			pike = &placed[i]
		}
	}
	if pike == nil || !pike.Off || pike.PY != 752 || pike.Toward != "down" {
		t.Fatalf("pike is not on the bottom edge pointing down: %+v", pike)
	}
	ink := cursorInk(pike.Hue)
	// The white arrow inside the dot, below its middle (pointing down).
	if !inkNear(img, ui.RGB(0xff, 0xff, 0xff), 600, 753, 1) {
		t.Error("the edge dot has no arrow")
	}
	if !inkNear(img, ink, 600, 752, 3) {
		t.Error("the edge dot is not drawn at the bottom edge")
	}
	if !inkNear(img, ink, int(pike.ChipX)+3, int(pike.ChipY)+8, 2) {
		t.Errorf("pike's chip is not drawn at %v,%v", pike.ChipX, pike.ChipY)
	}
}

func TestEveryCursorOnACardHasItsOwnHue(t *testing.T) {
	if hueOf("atlas") != hueOf("pike") {
		t.Skip("the fixture's two agents no longer share hueOf")
	}
	list := withSignal(nil, sig("atlas", "click", 10, 10, nil), t0)
	list = withSignal(list, sig("pike", "click", 20, 20, nil), t0.Add(time.Second))
	if list[0].Hue != hueOf("atlas") {
		t.Fatalf("the first to arrive keeps its own hue: %d", list[0].Hue)
	}
	if d := hueDistance(list[0].Hue, list[1].Hue); d < hueGap {
		t.Fatalf("atlas %d and pike %d are %d° apart", list[0].Hue, list[1].Hue, d)
	}
	// Working on, nobody's colour moves.
	before := list[1].Hue
	list = withSignal(list, sig("pike", "fill", 30, 30, nil), t0.Add(2*time.Second))
	list = withSignal(list, sig("atlas", "fill", 30, 30, nil), t0.Add(3*time.Second))
	if list[0].Hue == list[1].Hue || (list[0].Agent == "pike" && list[0].Hue != before) || (list[1].Agent == "pike" && list[1].Hue != before) {
		t.Fatalf("colours swapped while they worked: %+v", list)
	}
	// Eight on one card: the wheel cannot hold eight at hueGap, but every pair
	// stays at least 30° apart.
	var many []agentCursor
	for i := 0; i < cursorsPerCard; i++ {
		many = withSignal(many, sig(string(rune('a'+i))+"gent", "click", 10, 10, nil), t0.Add(time.Duration(i)*time.Second))
	}
	for i := range many {
		for j := i + 1; j < len(many); j++ {
			if hueDistance(many[i].Hue, many[j].Hue) < 30 {
				t.Fatalf("%s %d and %s %d are too close", many[i].Agent, many[i].Hue, many[j].Agent, many[j].Hue)
			}
		}
	}
}

func TestAChipMovedFromItsCursorIsTethered(t *testing.T) {
	list := withSignal(nil, sig("older", "click", 100, 100, nil), t0)
	list = withSignal(list, sig("newer", "click", 104, 102, nil), t0.Add(time.Second))
	got := layoutCursors(list, func(id string) string { return id }, 1000, 500, t0.Add(2*time.Second), false, noStay)
	moved := 0
	for _, p := range got {
		if p.Tethered {
			moved++
		}
	}
	if moved == 0 {
		t.Fatal("a chip stacking moved has no tether")
	}
	alone := layoutCursors(withSignal(nil, sig("a", "click", 100, 100, nil), t0), func(string) string { return "A" }, 1000, 500, t0, false, noStay)
	if alone[0].Tethered {
		t.Fatal("a chip where it belongs needs no tether")
	}
}

func TestEdgeMarkerPointsWhereTheAgentActs(t *testing.T) {
	for _, c := range []struct {
		x, y float64
		want string
	}{{300, 900, "down"}, {300, -50, "up"}, {1400, 200, "right"}, {-30, 200, "left"}} {
		got := layoutCursors(withSignal(nil, sig("a", "click", c.x, c.y, nil), t0), func(string) string { return "A" }, 1000, 500, t0, false, noStay)
		if got[0].Toward != c.want {
			t.Fatalf("%v,%v: %q, want %q", c.x, c.y, got[0].Toward, c.want)
		}
	}
}

func ftoa(f float64) string { b, _ := json.Marshal(f); return string(b) }

// inkNear says whether a pixel within r of x,y is close to col.
func inkNear(img image.Image, col ui.Color, x, y, r int) bool {
	for yy := y - r; yy <= y+r; yy++ {
		for xx := x - r; xx <= x+r; xx++ {
			cr, cg, cb, _ := img.At(xx, yy).RGBA()
			d := math.Abs(float64(cr>>8)-float64(col.R)) + math.Abs(float64(cg>>8)-float64(col.G)) + math.Abs(float64(cb>>8)-float64(col.B))
			if d < 40 {
				return true
			}
		}
	}
	return false
}

// The owner's shot (12-05): two greens 30° apart read as one colour.
func TestTwoGreensOnACardArePulledApart(t *testing.T) {
	for _, c := range []struct{ own, taken int }{{95, 150}, {120, 150}, {150, 180}, {180, 150}} {
		h := pickHue(c.own, []int{c.taken})
		if d := hueDistance(h, c.taken); d < hueGap {
			t.Fatalf("own %d beside %d became %d, only %d° apart", c.own, c.taken, h, d)
		}
	}
	if h := pickHue(262, []int{95}); h != 262 {
		t.Fatalf("a hue already far enough is kept: got %d", h)
	}
	// Agents that all want the same green: the first four stay hueGap apart,
	// and six still 40° apart.
	taken := []int{}
	for range 6 {
		taken = append(taken, pickHue(150, taken))
	}
	for i := range taken {
		for j := i + 1; j < len(taken); j++ {
			floor := 40
			if j < 4 {
				floor = hueGap
			}
			if hueDistance(taken[i], taken[j]) < floor {
				t.Fatalf("%v: %d and %d are under %d°", taken, taken[i], taken[j], floor)
			}
		}
	}
}

// The owner (12-05): a cursor must carry the agent's own state, not only where
// it last acted. Waiting is the one red; a reply is moss; working is white.
func TestCursorChipDotFollowsTheAgentsOwnState(t *testing.T) {
	for _, c := range []struct {
		turn string
		want ui.Color
	}{
		{"thinking", ui.RGB(0xff, 0xff, 0xff)},
		{"working", ui.RGB(0xff, 0xff, 0xff)},
		{"waiting", ui.RGB(0xc0, 0x39, 0x2b)},
		{"replied", ui.RGB(0x5f, 0x8a, 0x4c)},
		{"done", ui.RGB(0x5f, 0x8a, 0x4c)},
		{"idle", ui.RGB(0x8c, 0x83, 0x74)},
	} {
		got, ok := turnDot(c.turn)
		if !ok || got != c.want {
			t.Errorf("%s: %v %v, want %v", c.turn, got, ok, c.want)
		}
	}
	if _, ok := turnDot(""); ok {
		t.Error("an unknown phase draws no dot")
	}
	if turnDotColor(t, "waiting") == turnDotColor(t, "thinking") {
		t.Error("waiting and working share a dot colour")
	}
	if chipWidth("Atlas · click")-6.2*float64(len([]rune("Atlas · click"))) < 22 {
		t.Error("the chip leaves no room for the dot")
	}
}

func turnDotColor(t *testing.T, turn string) ui.Color {
	t.Helper()
	col, _ := turnDot(turn)
	return col
}

// QA (Note Dev, 2026-12-06): an agent holding a TODO while thinking/waiting
// keeps its cursor parked on that row past the leave time; it leaves once the
// agent replies or goes idle.
func TestACursorStaysWhileItsAgentHoldsWork(t *testing.T) {
	t0 := time.Unix(1000, 0)
	list := withSignal(nil, sig("solo", "fill", 200, 120, nil), t0)
	late := t0.Add(cursorLeaveAfter + time.Second)
	stay := func(agent string) bool { return agent == "solo" }
	if got := liveCursors(list, late, noStay); len(got) != 0 {
		t.Fatalf("a cursor with nobody on the work stayed: %v", got)
	}
	if got := liveCursors(list, late, stay); len(got) != 1 {
		t.Fatalf("a cursor whose agent holds the work left: %v", got)
	}
	placed := layoutCursors(list, func(string) string { return "A" }, 1000, 500, late, false, stay)
	if len(placed) != 1 || placed[0].Phase != cursorParked {
		t.Fatalf("held cursor: %+v, want one parked", placed)
	}
}
