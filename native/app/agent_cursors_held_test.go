package app

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Owner, 12-06: on the pinned page, which line each agent is editing and which
// TODO it holds, at a glance. The page names a row ([data-use-target] with
// data-use-label, signal.own); the chip says that row, and the cursor stays
// parked on it while the agent is still at work.

func heldSig(agent string) useSignalIn {
	return sig(agent, "fill", 900, 200, map[string]any{
		"label": "L5 · Fix the login",
		"own":   true,
		"box":   map[string]float64{"x": 40, "y": 180, "width": 920, "height": 40},
	})
}

func TestAPageNamedRowIsHeldAndItsChipSaysTheRow(t *testing.T) {
	list := withSignal(nil, heldSig("q"), t0)
	if !list[0].Held || list[0].Label != "L5 · Fix the login" {
		t.Fatalf("held row: %+v", list[0])
	}
	if got := chipWords("Quinn", list[0]); got != "Quinn · L5 · Fix the login" {
		t.Fatalf("chip: %q", got)
	}
	// The outline is the row the page named, not the input.
	if b := list[0].Box; b == nil || !nearF(b.X, 0.04) || !nearF(b.W, 0.92) {
		t.Fatalf("box: %+v", list[0].Box)
	}
	// A selector label from a page that names nothing keeps the verb, and is not held.
	plain := withSignal(nil, sig("a", "fill", 100, 100, map[string]any{"label": `input#act-L5`}), t0)
	if plain[0].Held || chipWords("Atlas", plain[0]) != `Atlas · fill input#act-L5` {
		t.Fatalf("plain: %+v %q", plain[0], chipWords("Atlas", plain[0]))
	}
	// A key after the fill (no place) keeps the row held.
	list = withSignal(list, sig("q", "key", -1, -1, nil), t0.Add(time.Second))
	if !list[0].Held {
		t.Fatal("a key let go of the row")
	}
}

// The render: two minutes after they acted, Quinn (thinking) still sits on the
// row it claimed, outlined and named; Atlas's plain click has left.
func TestAHeldRowIsDrawnLongAfterTheAction(t *testing.T) {
	s, _, _ := cursorPage(t)
	s.Activity = map[string]Activity{"quinn": {Phase: "thinking"}, "atlas": {Phase: "thinking"}}
	then := time.Now().Add(-2 * time.Minute)
	s.applyUseSignal(json.RawMessage(signalJSON("atlas", "click", 300, 160, "")), then)
	s.applyUseSignal(json.RawMessage(signalJSON("quinn", "fill", 960, 400,
		`,"box":{"x":40,"y":380,"width":1100,"height":40},"label":"L5 · Fix the login","own":true`)), then.Add(time.Millisecond))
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
	v := &castView{open: true, line: p3QuietLine{}, frame: frame, frameW: W, frameH: H, w: W, h: H}
	v.overlay = func(c *ui.Context, fx, fy, fw, fh float32) { s.drawCursors(c, "c1", fx, fy, fw, fh) }
	img := ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", W, H) }, W, H, 1)
	defer keepShot(t, "held-row", img)
	placed := layoutCursors(s.keepHeld(s.use.cursors["c1"]), s.cursorName, W, H, time.Now(), false)
	if len(placed) != 1 || placed[0].Agent != "quinn" || placed[0].Phase != cursorParked {
		t.Fatalf("placed: %+v", placed)
	}
	if w := chipWords(placed[0].Name, placed[0].agentCursor); w != "Quinn · L5 · Fix the login" {
		t.Fatalf("chip: %q", w)
	}
	// The chip is drawn (dimmed, parked): some of Quinn's hue near its start.
	if !inkNearLoose(img, cursorInk(placed[0].Hue), int(placed[0].ChipX)+8, int(placed[0].ChipY)+8, 6) {
		t.Error("the held row's chip is not drawn")
	}
}

// inkNearLoose: a pixel within r whose hue is close to col's, whatever its alpha over the page.
func inkNearLoose(img image.Image, col ui.Color, x, y, r int) bool {
	cr, cg, cb := int(col.R), int(col.G), int(col.B)
	for dy := -r; dy <= r; dy++ {
		for dx := -r; dx <= r; dx++ {
			pr, pg, pb, _ := img.At(x+dx, y+dy).RGBA()
			R, G, B := int(pr>>8), int(pg>>8), int(pb>>8)
			// The page is near-white; a dimmed chip moves each channel toward col's.
			if (R-0xfb)*(cr-0xfb)+(G-0xf8)*(cg-0xf8)+(B-0xf1)*(cb-0xf1) > 3000 {
				return true
			}
		}
	}
	return false
}

func TestAHeldCursorStaysWhileItsAgentWorksAndLeavesAfter(t *testing.T) {
	s := &Store{}
	list := withSignal(nil, heldSig("q"), t0)
	late := t0.Add(10 * cursorLeaveAfter)
	for _, c := range []struct {
		turn string
		live bool
	}{{"thinking", true}, {"working", true}, {"waiting", true}, {"replied", false}, {"idle", false}, {"", false}} {
		s.Activity = map[string]Activity{}
		if c.turn != "" {
			s.Activity["q"] = Activity{Phase: c.turn}
		}
		kept := s.keepHeld(list)
		if got := len(liveCursors(kept, late)) == 1; got != c.live {
			t.Errorf("%q: live %v, want %v", c.turn, got, c.live)
		}
		if c.live && kept[0].phaseAt(late) != cursorParked {
			t.Errorf("%q: a kept cursor is parked (dimmed), not active", c.turn)
		}
	}
	// keepHeld never writes into the stored list.
	if list[0].Keep {
		t.Fatal("Keep leaked into the stored cursor")
	}
	// An unheld cursor leaves after a minute whatever its agent is doing.
	s.Activity = map[string]Activity{"a": {Phase: "thinking"}}
	plain := withSignal(nil, sig("a", "click", 100, 100, nil), t0)
	if len(liveCursors(s.keepHeld(plain), late)) != 0 {
		t.Fatal("an unheld cursor stayed")
	}
}

// QA + Cookrew_dev, 12-06: on the TODO board card, a cursor wears exactly its
// agent's hueOf, so it matches the page's Who column. Other cards keep the
// distinct-hue rule.
func TestTheBoardsCursorsWearTheirAgentsHue(t *testing.T) {
	if hueOf("atlas") != hueOf("pike") {
		t.Skip("the fixture pair no longer shares hueOf")
	}
	board := p3Store(t, StopWorkspaces)
	board.Workspace = &Workspace{Nodes: []Card{{ID: "c1", Kind: "browser", Name: "TODO", URL: "https://note.cookrew.dev/d/r"}}}
	board.applyUseSignal(json.RawMessage(signalJSON("atlas", "click", 300, 160, "")), time.Now())
	board.applyUseSignal(json.RawMessage(signalJSON("pike", "click", 500, 200, "")), time.Now())
	for _, cur := range board.use.cursors["c1"] {
		if cur.Hue != hueOf(cur.Agent) {
			t.Errorf("board %s: hue %d, want hueOf %d", cur.Agent, cur.Hue, hueOf(cur.Agent))
		}
	}
	other := p3Store(t, StopWorkspaces)
	other.Workspace = &Workspace{Nodes: []Card{{ID: "c1", Kind: "browser", Name: "Release notes", URL: "https://notes.example/"}}}
	other.applyUseSignal(json.RawMessage(signalJSON("atlas", "click", 300, 160, "")), time.Now())
	other.applyUseSignal(json.RawMessage(signalJSON("pike", "click", 500, 200, "")), time.Now())
	taken := other.use.cursors["c1"]
	if len(taken) == 2 && taken[0].Hue == taken[1].Hue {
		t.Errorf("two agents share a hue on a plain card: %d", taken[0].Hue)
	}
}
