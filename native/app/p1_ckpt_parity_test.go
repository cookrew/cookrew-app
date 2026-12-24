package app

import (
	"context"
	"encoding/json"
	"image"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The checkpoint tag CHAT shows while its transcript scrolls (CheckpointTimeline.tsx,
// tagOnly): Reviewer's chat read from its second turn — T1 at the top of a
// 460-tall view, the tag naming it on the rail's T1 fraction.
func TestP1ParityCheckpointTag(t *testing.T) {
	s, settle := p2Store(t)
	s.src = p1IndexSource{s.src.(p2DeskSource)}
	s.openFull("rr-reviewer")
	s.deep.marqueeAt = func() float64 { return 0 } // the reference's marquee, frozen at its start
	view := ui.NewTester(s.View, 1180, 460)
	for i := 0; i < 4; i++ {
		view.Frame()
		time.Sleep(30 * time.Millisecond)
		settle()
	}
	m := s.chatOf("rr-reviewer")
	// The reader scrolled so T1's turn starts at the top of the view: where T0 ends. T1's own place
	// is known only once it is painted, and from the top a tall T0 leaves it under the view.
	m.scroll.Y = 0
	view.Frame()
	settle()
	m.mu.Lock()
	t1 := m.seen[0].Y + m.seen[0].H - m.viewR.Y
	m.mu.Unlock()
	m.scroll.Y = t1
	for i := 0; i < 3; i++ {
		view.Frame()
		settle()
	}
	if m.active != 1 {
		t.Fatalf("T%d in view, not T1", m.active)
	}
	if !m.hasActive {
		t.Fatalf("no checkpoint in view after scrolling to the top")
	}
	if os.Getenv("P1_TURNS") != "" {
		for id, r := range m.seen {
			t.Logf("turn %d y %.2f h %.2f", id, r.Y-m.viewR.Y, r.H)
		}
	}
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	got := view.Image()
	writePNG(t, filepath.Join(out, "p1-ckpttag.png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p1-ckpttag.png"))
	if err != nil {
		t.Fatalf("no reference (%v); run parity/ref-p1-full.mjs", err)
	}
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	// The tag's own box (791,225.5 336×31) and its lift round it.
	crop := image.Rect(783, 216, 1135, 266)
	mean, off, diff := compare(got.SubImage(crop), ref.(sub).SubImage(crop))
	writePNG(t, filepath.Join(out, "p1-ckpttag-diff.png"), diff)
	t.Logf("%-20s %v mean |Δ| %.2f, %.1f%% off", "ckpttag", crop, mean, off*100)
	if mean > 4.5 || off > 0.06 {
		t.Errorf("ckpttag is not the picture it was: mean %.2f (budget 4.50), off %.1f%% (budget 6.0%%)", mean, off*100)
	}
}

// p1IndexSource answers stream:open as the reference page does
// (ref-fixture/main.ts · streamOpen): the whole index, then the tail.
type p1IndexSource struct{ p2DeskSource }

func (p p1IndexSource) StreamOpen(_ context.Context, id string) (json.RawMessage, error) {
	blocks, final := p.transcript(id)
	if len(blocks) == 0 {
		return json.RawMessage(`{"index":[],"tail":null}`), nil
	}
	index := make([]map[string]any, 0, len(blocks))
	for _, raw := range blocks {
		var b struct {
			ID                 string `json:"id"`
			Ordinal            int    `json:"ordinal"`
			StartedAt, EndedAt int64
			Prompt, File       string
		}
		json.Unmarshal(raw, &b)
		index = append(index, map[string]any{"identity": b.ID, "ordinal": b.Ordinal, "startedAt": b.StartedAt, "endedAt": b.EndedAt,
			"promptHead": strings.SplitN(b.Prompt, "\n", 2)[0], "compacted": false, "file": b.File})
	}
	return json.Marshal(map[string]any{"index": index, "tail": map[string]any{"block": blocks[len(blocks)-1], "final": final}})
}

// The marquee travels its overflow over 6s and comes back over the next 6.
func TestP1MarqueeShift(t *testing.T) {
	for _, c := range []struct{ t, want float64 }{{0, 0}, {3, 50}, {6, 100}, {9, 50}, {12, 0}, {15, 50}} {
		if got := p1MarqueeShift(100, c.t); math.Abs(float64(got)-c.want) > 1e-3 {
			t.Errorf("at %gs: %g, want %g", c.t, got, c.want)
		}
	}
	if got := p1MarqueeShift(0, 3); got != 0 {
		t.Errorf("a title that fits moved %g", got)
	}
}

// T0 is a checkpoint like any other: reading the first turn shows its tag.
func TestP1CheckpointTagFirstTurn(t *testing.T) {
	s, settle := p2Store(t)
	s.src = p1IndexSource{s.src.(p2DeskSource)}
	s.openFull("rr-reviewer")
	view := ui.NewTester(s.View, 1180, 460)
	for i := 0; i < 4; i++ {
		view.Frame()
		time.Sleep(30 * time.Millisecond)
		settle()
	}
	m := s.chatOf("rr-reviewer")
	m.scroll.Y = 0
	for i := 0; i < 3; i++ {
		view.Frame()
		settle()
	}
	if !m.hasActive || m.active != 0 {
		t.Fatalf("T%d in view (has %v), not T0", m.active, m.hasActive)
	}
	// The tag shows while its clock is fresh (F1); a focus the clock never saw stays hidden.
	if since := time.Since(time.UnixMilli(s.deep.tagSince)); s.deep.tagFocus != 1 || since > tagIdle {
		t.Fatalf("T0's tag is not showing: focus %d, clock %v old", s.deep.tagFocus, since)
	}
}
