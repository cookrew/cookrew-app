package app

import (
	"context"
	"image"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// LanePane.tsx: the lanes ref-p7-shots.mjs · lanes names (change them together).
var p7LaneList = []source.LaneInfo{
	{Path: "/w/release", Branch: "main", Base: "main", IsMain: true},
	{Path: "/w/release/.lanes/scout", Branch: "lane/scout", Base: "main", Dirty: true, Conflicts: []string{"notes.md"}, Ahead: 2, Behind: 1},
}

type p7LaneSource struct {
	source.Source
	mu     sync.Mutex
	landed []bool
	auto   []bool
}

func (*p7LaneSource) ListLanes(context.Context, string) ([]source.LaneInfo, error) {
	return p7LaneList, nil
}
func (*p7LaneSource) OpenLane(context.Context, string, string) error { return nil }
func (p *p7LaneSource) LandLane(_ context.Context, _ string, closeLane bool) (source.LandResult, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.landed = append(p.landed, closeLane)
	return source.LandResult{Reason: "conflict", Files: []string{"notes.md"}}, nil
}
func (*p7LaneSource) CloseLane(context.Context, string) error { return nil }
func (p *p7LaneSource) AutoLand(_ context.Context, _ string, on bool) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.auto = append(p.auto, on)
	return nil
}

// p7LaneMenu is the card menu at (400,120) on Scout in cwd, at LANE, its lanes read.
func p7LaneMenu(t *testing.T, cwd string, last *source.LandResult) (*Store, *p7LaneSource, chan func(), func()) {
	RegisterFonts()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second*testSlow)
	updates := make(chan func(), 32)
	src := &p7LaneSource{}
	s := &Store{Skin: "ink", src: src, ctx: ctx, update: func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	}, Workspace: &Workspace{Name: "Release Room", Nodes: []Card{{ID: "scout-1", Kind: "terminal", Name: "Scout", Cwd: cwd, Command: "claude", LaneLast: last}}}}
	s.openCardMenu("scout-1", 400, 120)
	s.cards.menu.goTo("lane", s.cardNode("scout-1"))
	return s, src, updates, cancel
}

func p7LaneView(s *Store) func(*ui.Context) {
	return func(c *ui.Context) {
		k := InkOf("ink", false)
		ui.Box(c).Fill().Background(k.Paper).Children(func() { s.cardMenuView(c, k, 1180, 760) })
	}
}

func p7LaneShot(t *testing.T, name string, s *Store, updates chan func(), crop image.Rectangle) {
	ui.Render(p7LaneView(s), 1180, 760, 1)
	for s.cards.menu.p7Lanes == nil {
		select {
		case fn := <-updates:
			fn()
		case <-s.ctx.Done():
			t.Fatal("the lanes were never read")
		}
	}
	got := ui.Render(p7LaneView(s), 1180, 760, 1)
	writePNG(t, "../parity/out/p7-"+name+".png", got)
	parityOnMac(t)
	want, err := readPNG("../parity/ref/p7-" + name + ".png")
	if err != nil {
		t.Fatal(err)
	}
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	mean, off, _ := compare(got.SubImage(crop), want.(sub).SubImage(crop))
	t.Logf("%-16s %v mean |Δ| %.2f / 255, %.1f%% off", name, crop, mean, off*100)
	if mean > 4.5 || off > .06 {
		t.Errorf("%s drifted: mean %.2f, off %.1f%%; see parity/out/p7-%s.png", name, mean, off*100, name)
	}
}

func TestP7ParityLaneOpen(t *testing.T) {
	s, _, updates, cancel := p7LaneMenu(t, "/w/release", nil)
	defer cancel()
	p7LaneShot(t, "lane-open", s, updates, image.Rect(396, 116, 656, 320))
}

func TestP7ParityLaneIn(t *testing.T) {
	s, _, updates, cancel := p7LaneMenu(t, "/w/release/.lanes/scout", &source.LandResult{Reason: "conflict", Files: []string{"notes.md"}})
	defer cancel()
	p7LaneShot(t, "lane-in", s, updates, image.Rect(396, 116, 656, 404))
}

// LAND answers in place; the AUTO-LAND line flips the card's auto-land.
func TestP7LaneLandsAndAutoLands(t *testing.T) {
	s, src, updates, cancel := p7LaneMenu(t, "/w/release/.lanes/scout", nil)
	defer cancel()
	tt := ui.NewTester(p7LaneView(s), 1180, 760)
	pump := func(what string, done func() bool) {
		for !done() {
			select {
			case fn := <-updates:
				fn()
				tt.Frame()
			case <-s.ctx.Done():
				t.Fatalf("waiting for %s: %q", what, tt.Texts())
			}
		}
	}
	pump("the lanes", func() bool { return s.cards.menu.p7Lanes != nil })
	tt.Frame()
	if !tt.HasText("lane/scout") || !tt.HasText("1 in conflict") || tt.HasText("OPEN LANE") {
		t.Fatalf("in a lane: %q", tt.Texts())
	}
	must(t, tt.Click("LAND"))
	pump("the answer", func() bool { return s.cards.menu.p7Answer != nil && !s.cards.menu.busy })
	tt.Frame()
	if !tt.HasText("Conflict in the lane: notes.md — resolve there, commit, LAND again") || len(src.landed) != 1 || src.landed[0] {
		t.Fatalf("land: %v %q", src.landed, tt.Texts())
	}
	must(t, tt.Click("AUTO-LAND after each turn"))
	pump("auto-land", func() bool { src.mu.Lock(); defer src.mu.Unlock(); return len(src.auto) == 1 && !s.cards.menu.busy })
	if !src.auto[0] {
		t.Fatalf("auto-land asked %v", src.auto)
	}
}
