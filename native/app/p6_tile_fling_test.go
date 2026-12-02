package app

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// drawnFront is the sheet the last frame painted in front of the deck (p6Deck labels it), read
// from the screen, not from the tile's state.
func (r *p6TileRun) drawnFront() string {
	for _, s := range r.v.Texts() {
		if strings.HasPrefix(s, "In front: ") {
			return strings.TrimPrefix(s, "In front: ")
		}
	}
	return ""
}

func (r *p6TileRun) openedTitle() string {
	for _, d := range r.s.p6TileDeck(r.ws) {
		if d.ID == r.s.item {
			return d.Title
		}
	}
	return ""
}

// fling drags the open fan sideways by steps × step px (negative is towards the next sheet),
// as fast as the events come; frames between the moves or none, as a real mouse may give.
func (r *p6TileRun) fling(steps int, step float32, frameEach bool) {
	fan := r.rect(r.ws.Name + " artifacts deck")
	x, y := fan.X+fan.W/2, fan.Y+fan.H/2
	if step < 0 {
		x = fan.X + fan.W*0.85
	} else {
		x = fan.X + fan.W*0.15
	}
	r.v.Press(x, y)
	r.v.Frame()
	for i := 1; i <= steps; i++ {
		r.v.Move(x+float32(i)*step, y)
		if frameEach {
			r.v.Frame()
		}
	}
	r.v.Release(x+float32(steps)*step, y)
}

// The fan a mouse opened goes a second after the mouse leaves it (closeSoon, LINGER_MS) — a
// second of the window's clock, which c.After wakes the view by; not the wall's, which a busy
// machine stretches between two builds (it shut fans under load before their press landed).
func TestTileFanLingersOnTheWindowsClock(t *testing.T) {
	r := p6TileStart(t)
	lbl := r.ws.Name + " artifacts deck"
	r.clickIn(lbl)
	if !r.tile().open {
		t.Fatal("the fan did not open")
	}
	r.v.Move(5, 5) // off the tile
	r.frame()
	time.Sleep(1100 * time.Millisecond) // the wall's second, the window's still
	r.frame()
	if !r.tile().open {
		t.Fatal("the fan shut on the wall's clock, the window's had not moved")
	}
	r.v.Advance(1100 * time.Millisecond)
	r.frame()
	if r.tile().open {
		t.Fatal("the fan was still open a second after the mouse left")
	}
}

// A fling (a fast drag, its throw adding half a sheet) and a press on the open fan straight
// after it, no frame let settle: the press opens the sheet painted in front at that moment
// (useSwipe: go() sets the index on the pointer's release, the sheets' pose follows it, and the
// click reads items[index]; here there is no settle that moves the index after the release).
// 2026-12-02 on 0.7.1 once a drag then a press opened QA note 2 while QA note 3 was in front.
func TestTileFlingThenPressOpensTheSheetDrawnInFront(t *testing.T) {
	type gesture struct {
		steps     int
		step      float32
		frameEach bool
	}
	for _, tc := range []struct {
		name  string
		moves []gesture
		wheel float32
		want  int
	}{
		{"fling, a frame each move", []gesture{{6, -28, true}}, 0, 1},
		{"fling, no frame between", []gesture{{6, -28, false}}, 0, 1},
		{"long fling", []gesture{{12, -30, true}}, 0, 2},
		{"two flings at once", []gesture{{6, -28, true}, {6, -28, false}}, 0, 2},
		{"there and back", []gesture{{12, -30, false}, {6, 28, false}}, 0, 1},
		{"wheel", nil, 45, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := p6TileStart(t)
			deck := r.s.p6TileDeck(r.ws)
			lbl := r.ws.Name + " artifacts deck"
			r.clickIn(lbl)
			for _, g := range tc.moves {
				r.fling(g.steps, g.step, g.frameEach)
			}
			if tc.wheel != 0 {
				fan := r.rect(lbl)
				r.v.Wheel(fan.X+fan.W/2, fan.Y+fan.H/2, tc.wheel, 0)
			}
			r.v.Frame() // the one frame the release paints; then the press, at once
			drawn := r.drawnFront()
			if drawn != deck[tc.want].Title {
				t.Fatalf("in front after the gesture: %q, want %q", drawn, deck[tc.want].Title)
			}
			fan := r.rect(lbl)
			r.v.ClickAt(fan.X+fan.W/2, fan.Y+fan.H/2)
			r.frame()
			if got := r.openedTitle(); got != drawn {
				t.Fatalf("the press opened %q (item %q), the sheet in front was %q", got, r.s.item, drawn)
			}
		})
	}
	// The deck is the tile's by place, as useSwipe's index is: a canvas that changes under a held
	// place (a new note, newest first) moves another sheet there — and that one is both drawn
	// and opened, never one and the other.
	t.Run("deck changes under the place", func(t *testing.T) {
		r := p6TileStart(t)
		lbl := r.ws.Name + " artifacts deck"
		if front := r.s.frontWorkspace(); front == nil || front.ID != r.ws.ID || r.s.Workspace == nil {
			t.Skip("the fixture's deck is not the canvas's")
		}
		r.clickIn(lbl)
		r.fling(6, -28, true)
		r.v.Frame()
		before := r.drawnFront()
		ws := r.s.Workspace
		var note Card
		json.Unmarshal([]byte(`{"kind":"note","id":"late-note","name":"Late note","content":"x"}`), &note)
		ws.Nodes = append(ws.Nodes, note)
		r.ws.Loose = append(r.ws.Loose, FleetAttachment{ID: "late-note", Kind: "note", Title: "Late note"})
		r.frame()
		drawn := r.drawnFront()
		fan := r.rect(lbl)
		r.v.ClickAt(fan.X+fan.W/2, fan.Y+fan.H/2)
		r.frame()
		if got := r.openedTitle(); got != drawn {
			t.Fatalf("after the deck changed (%q → %q in front) the press opened %q", before, drawn, got)
		}
		t.Logf("in front before the new note %q, after %q", before, drawn)
	})
}
