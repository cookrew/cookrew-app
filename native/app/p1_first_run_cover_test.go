package app

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// p1StageState is what input reaching the stage would change: the stop and
// the workspace it shows, the sheets the stage opens, and each tile's deck,
// card and the last press it saw (a tile observes every press that passes
// it, T3).
func p1StageState(s *Store) string {
	var tiles []string
	for id, t := range s.p6.tiles {
		tiles = append(tiles, fmt.Sprintf("%s{sheet %d open %v card %v %q press %v %v down %d up %d}",
			id, t.index, t.open, t.agentMode, t.agent, t.press, t.active, t.downAt.UnixNano(), t.upAt.UnixNano()))
	}
	slices.Sort(tiles)
	return fmt.Sprintf("stop %v open %q pending %v front %q creating %v card %q full %q item %q wall %v board %v more %v tiles %v",
		s.stop, s.open, s.pending, s.List.ActiveID, s.creating != nil, s.card, s.full, s.item, s.wall != nil, s.board != nil, s.moreOpen, tiles)
}

func p1Near(a, b ui.Rect) bool {
	d := func(x, y float32) bool { return x-y < 1 && y-x < 1 }
	return d(a.X, b.X) && d(a.Y, b.Y) && d(a.W, b.W) && d(a.H, b.H)
}

func p1Inside(r ui.Rect, x, y float32) bool {
	return x >= r.X && x <= r.X+r.W && y >= r.Y && y <= r.Y+r.H
}

// D-P1-3: while the first run's page is up — the check, the first task, the
// wait — the stage under it takes no input. The page is a scroll the size of
// the stage built over it (firstRunView · ZIndex 50), as first-run.css's
// .fr-stage (absolute, inset 0, z-index 46) is over the zoom and its controls
// (z-index 44): a press where one of the stage's controls stands is the
// page's, never the control's; a drag or a sideways wheel where the deck
// stands turns nothing; Tab never stops in the stage. The stage is still
// built under the page and its controls are still in the accessibility tree,
// as the scene stays in the DOM under .fr-stage (only .zv-controls and
// .cr-dock go, by visibility: hidden, at the check; the native dock is not
// built while the page is up).
func TestP1FirstRunCoversTheStage(t *testing.T) {
	src := &firstSource{accountSource: &accountSource{fx: loadFixture(t)}, stage: "preflight"}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 760)
	settle := func() {
		for i := 0; i < 4; i++ {
			for more := true; more; {
				select {
				case fn := <-updates:
					fn()
				default:
					more = false
				}
			}
			tt.Frame()
		}
	}
	for !(tt.HasText("Let’s check this computer") && tt.HasText("Not found")) {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		case <-ctx.Done():
			t.Fatalf("no check: %q", tt.Texts())
		}
		tt.Frame()
	}
	settle()

	// The stage's controls where they stand, read off the stage itself, as a
	// person sees it after Look around first. A press makes a group of a box
	// (MyGo's role for a pressable box with a label), or a button.
	s.first.away = true
	settle()
	type control struct {
		name string
		at   ui.Rect
	}
	var controls []control
	var deck ui.Rect
	for _, a := range tt.AccessAll() {
		if (a.Role != ui.RoleGroup && a.Role != ui.RoleButton) || a.Name == "" || a.Name == "Back to getting started" ||
			a.Bounds.Y < HeaderH || a.Bounds.W <= 0 || a.Bounds.H <= 0 {
			continue
		}
		controls = append(controls, control{a.Name, a.Bounds})
		if a.Name == "Release Room artifacts deck" {
			deck = a.Bounds
		}
	}
	for _, want := range []string{"New workspace", "Open Release Room agents", "Open Release Room artifacts", "Release Room artifacts deck", "Open Docs Site agents", "workspaces", "Zoom out"} {
		if !slices.ContainsFunc(controls, func(c control) bool { return c.name == want }) {
			t.Fatalf("the stage shows no %q: %v", want, controls)
		}
	}
	stageControl := func(a ui.AccessInfo) bool {
		return slices.ContainsFunc(controls, func(c control) bool { return c.name == a.Name && p1Near(c.at, a.Bounds) })
	}
	drag := func(x, y float32) {
		tt.Press(x, y)
		tt.Frame()
		for i := 1; i <= 12; i++ {
			tt.Move(x-float32(i)*14, y)
			tt.Frame()
		}
		tt.Release(x-168, y)
		settle()
	}

	pages := []struct{ name, state, says string }{
		{"the check", `{"stage":"preflight","task":null}`, "Let’s check this computer"},
		{"the first task", `{"stage":"task","task":null}`, "What should your agent do?"},
		{"the wait", `{"stage":"task","task":{"state":"holding","id":"new-agent","words":"x","harness":"Claude Code","wait":"starting"}}`, "Claude Code is starting"},
	}
	for _, p := range pages {
		s.applyFirstRun(json.RawMessage(p.state))
		s.first.away, s.first.recheck = false, false
		settle()
		if !s.firstShowing() || !tt.HasText(p.says) {
			t.Fatalf("%s is not up: %q", p.name, tt.Texts())
		}
		// What of the page's own holds a place: whatever is named in it, but its words.
		var page []ui.Rect
		for _, a := range tt.AccessAll() {
			if a.Name != "" && a.Role != ui.RoleText && a.Bounds.Y+a.Bounds.H > HeaderH && !stageControl(a) {
				page = append(page, a.Bounds)
			}
		}
		before := p1StageState(s)
		inTree, pressed := 0, 0
		for _, c := range controls {
			// MyGo's own rule for where a press goes (it sends nothing when it errs):
			// still in the tree under the page, the control is not the target at its centre.
			if at, ok := tt.Find(c.name); ok && p1Near(at, c.at) {
				inTree++
				if err := tt.Click(c.name); err == nil {
					t.Errorf("%s: a press on the stage's %q (%v) went through the page", p.name, c.name, c.at)
				}
			}
			// A press in the control's place where the page holds nothing of its own:
			// its centre, else the first point of a 5×5 grid over it that is free.
			spots := [][2]float32{{c.at.X + c.at.W/2, c.at.Y + c.at.H/2}}
			for i := float32(0); i < 5; i++ {
				for j := float32(0); j < 5; j++ {
					spots = append(spots, [2]float32{c.at.X + c.at.W*(i+0.5)/5, c.at.Y + c.at.H*(j+0.5)/5})
				}
			}
			for _, at := range spots {
				if slices.ContainsFunc(page, func(r ui.Rect) bool { return p1Inside(r, at[0], at[1]) }) {
					continue
				}
				tt.ClickAt(at[0], at[1])
				settle()
				pressed++
				if got := p1StageState(s); got != before {
					t.Errorf("%s: a press in the stage's %q at (%.0f, %.0f) reached the stage:\n  before %s\n  after  %s", p.name, c.name, at[0], at[1], before, got)
					before = got
				}
				if !s.firstShowing() || s.first.away || !tt.HasText(p.says) {
					t.Fatalf("%s: a press in the stage's %q at (%.0f, %.0f) took the page away: %q", p.name, c.name, at[0], at[1], tt.Texts())
				}
				break
			}
		}
		t.Logf("%s: %d of the stage's %d controls still in the tree under it, none the target; pressed in %d of their places", p.name, inTree, len(controls), pressed)
		if inTree == 0 || pressed < len(controls)/2 {
			t.Errorf("%s: too little was tried: %d in the tree, %d of %d places pressed", p.name, inTree, pressed, len(controls))
		}
		// Where the deck stands: a sideways drag and a sideways wheel, each of which turns it on the stage.
		drag(deck.X+deck.W*0.7, deck.Y+deck.H/2)
		tt.Wheel(deck.X+deck.W/2, deck.Y+deck.H/2, 45, 0)
		settle()
		if got := p1StageState(s); got != before {
			t.Errorf("%s: a drag or a wheel over the deck reached it:\n  before %s\n  after  %s", p.name, before, got)
		}
		// Tab walks the page and the bar above it, never the stage under it.
		for i := 0; i < 24; i++ {
			tt.Key(0, ui.KeyTab)
			tt.Frame()
			for _, a := range tt.AccessAll() {
				if a.Focused && stageControl(a) {
					t.Errorf("%s: Tab stopped on the stage's %q under the page", p.name, a.Name)
				}
			}
		}
	}

	// The same input with the stage shown: each reaches it (else the above proves nothing).
	s.first.away = true
	settle()
	for _, try := range []struct {
		what string
		do   func()
	}{
		{"a sideways wheel over the deck", func() { tt.Wheel(deck.X+deck.W/2, deck.Y+deck.H/2, 45, 0) }},
		{"a sideways drag over the deck", func() { drag(deck.X+deck.W*0.7, deck.Y+deck.H/2) }},
		{"a press on the deck", func() { tt.ClickAt(deck.X+deck.W/2, deck.Y+deck.H/2) }},
	} {
		before := p1StageState(s)
		try.do()
		settle()
		if p1StageState(s) == before {
			t.Errorf("with the stage shown, %s changed nothing: %s", try.what, before)
		}
	}
}
