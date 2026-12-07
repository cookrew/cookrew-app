package app

import (
	"encoding/json"
	"hash/fnv"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// pixelsOf is a digest of what the window shows inside r (window DIPs).
func pixelsOf(tt *ui.Tester, r ui.Rect, w float32) uint64 {
	img := tt.Image()
	sc := float32(img.Bounds().Dx()) / w
	h := fnv.New64a()
	for y := int(r.Y * sc); y < int((r.Y+r.H)*sc); y++ {
		for x := int(r.X * sc); x < int((r.X+r.W)*sc); x++ {
			p := img.RGBAAt(x, y)
			h.Write([]byte{p.R, p.G, p.B, p.A})
		}
	}
	return h.Sum64()
}

// movesAt draws the window at two moments of the faces' clock and says whether r changed.
func movesAt(t *testing.T, s *Store, tt *ui.Tester, find string, w float32) bool {
	t.Helper()
	clock := 0.0
	s.p6.faceAt = func() float64 { return clock }
	tt.Frame()
	r, ok := tt.Find(find)
	if !ok {
		t.Fatalf("no %q: %q", find, tt.Texts())
	}
	clock = 300
	settle(tt)
	a := pixelsOf(tt, r, w)
	clock = 750
	settle(tt)
	return a != pixelsOf(tt, r, w)
}

// settle draws twice: a part whose look changed without its layout (a pip's
// colour, a dot's opacity) shows in the picture of the frame after.
func settle(tt *ui.Tester) {
	tt.Frame()
	tt.Frame()
}

// atRest draws until the zoom's walk between stops has ended: it runs on the
// wall clock (m15_tween.go · nowMs), so a picture taken on the way is a blend.
func atRest(t *testing.T, s *Store, tt *ui.Tester) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for tt.Frame(); s.m15Moving(); tt.Frame() {
		if time.Now().After(deadline) {
			t.Fatal("the zoom never came to rest")
		}
		time.Sleep(20 * time.Millisecond)
	}
	settle(tt)
}

// A working agent's face moves on every surface that shows it, as InkAvatar's
// CSS moves every .ink-avatar.working; under reduced motion it stands still.
// Before: the card, the full view's head, a workspace tile, the devices stop,
// the deck and every menu drew a still glyph (owner 12-04: "很多显示的是静态的").
func TestFacesMoveOnEverySurface(t *testing.T) {
	const W = 1400
	cases := []struct {
		name  string
		setup func(s *Store)
		find  string
	}{
		{"workspace tile", func(s *Store) { s.goStop(StopWorkspaces) }, "Reviewer"},
		{"devices stop", func(s *Store) { s.goStop(StopDevices) }, "Reviewer, working, in Release Room"},
		{"agent card", func(s *Store) { s.goStop(StopAgents); s.card = "rr-reviewer" }, "Open Reviewer in full"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			for _, reduced := range []bool{false, true} {
				s, _, _, cancel := deepStore(t)
				setPhase(t, s, "rr-reviewer", "thinking")
				c.setup(s)
				tt := ui.NewTester(s.View, W, 900)
				tt.SetPreferences(ui.Preferences{ReduceMotion: reduced, TextScale: 1})
				atRest(t, s, tt)
				moved := movesAt(t, s, tt, c.find, W)
				cancel()
				if !reduced && !moved {
					t.Errorf("a working face stands still on the %s", c.name)
				}
				if reduced && moved {
					t.Errorf("a working face moves on the %s under reduced motion", c.name)
				}
			}
		})
	}
}

// A workspace tile's faces are AgentFace: a running subagent's seal and a
// monitor's watch show there too. Before: only the crew, the card, the full
// view and the bar had them, and the tiles — the overview the owner looks at —
// drew the bare face (the live replay of 12-04: Devices Agent修 with a running
// subagent, its red 1 on the crew, nothing on its tile).
func TestTileFaceCarriesSealAndWatch(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	setPhase(t, s, "rr-reviewer", "thinking")
	s.goStop(StopWorkspaces)
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	atRest(t, s, tt)
	r, ok := tt.Find("Reviewer")
	if !ok {
		t.Fatalf("no Reviewer on its tile: %q", tt.Texts())
	}
	k := InkOf(s.Skin, false)
	if n := countNear(tt, r, k.Watch); n < 4 {
		t.Errorf("no watch on the tile's face: %d teal pixels", n)
	}
	before := countNear(tt, r, k.Wait)
	s.applyWatch(source.Change{Kind: source.SubagentsChanged, Payload: json.RawMessage(`{"terminalId":"rr-reviewer","subagents":[]}`)})
	tt.Frame()
	if after := countNear(tt, r, k.Wait); before-after < 8 {
		t.Errorf("no seal on the tile's face: %d red pixels with a running subagent, %d without", before, after)
	}
}

// The deck's pager says each agent's state as deck.css does: an agent at rest
// or done watching through a monitor is the watch's teal ring (StageView ·
// statusOf); working, waiting and the rest keep their own. Before: the pager
// knew no monitors and drew the resting ring.
func TestPagerDotSaysMonitoring(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	for _, c := range []struct{ status, want string }{{"idle", "monitoring"}, {"done", "monitoring"}, {"working", "working"}, {"waiting", "waiting"}} {
		if got := s.pipTone("rr-reviewer", c.status); got != c.want {
			t.Errorf("%s with a monitor: %q, want %q", c.status, got, c.want)
		}
	}
	s.applyWatch(source.Change{Kind: source.MonitorsChanged, Payload: json.RawMessage(`{"terminalId":"rr-reviewer","monitors":[]}`)})
	if got := s.pipTone("rr-reviewer", "idle"); got != "idle" {
		t.Errorf("idle once the monitor ended: %q", got)
	}
}

// The pager's dots move as deck.css moves them: the working arc turns once in
// 1.8 s (linear), the waiting dot blinks to 0.35 at 600 ms of its 1.2 s; the
// one in front and every dot under reduced motion stand still.
func TestPagerDotMotion(t *testing.T) {
	if turn, op := pipMotion("working", false, false, 450); math.Abs(turn-90) > 0.01 || op != 1 {
		t.Errorf("working at 450 ms: turn %v op %v", turn, op)
	}
	if _, op := pipMotion("waiting", false, false, 600); math.Abs(op-0.35) > 0.01 {
		t.Errorf("waiting at 600 ms: op %v", op)
	}
	if _, op := pipMotion("waiting", false, false, 0); op != 1 {
		t.Errorf("waiting at 0 ms: op %v", op)
	}
	for _, c := range []struct {
		on, reduced bool
	}{{true, false}, {false, true}} {
		if turn, op := pipMotion("waiting", c.on, c.reduced, 600); turn != 0 || op != 1 {
			t.Errorf("on %v reduced %v: turn %v op %v", c.on, c.reduced, turn, op)
		}
		if turn, _ := pipMotion("working", c.on, c.reduced, 450); turn != 0 {
			t.Errorf("on %v reduced %v: a working dot turned %v", c.on, c.reduced, turn)
		}
	}
}

func TestPagerActiveAgentIsInkPill(t *testing.T) {
	s := &Store{full: "a"}
	crew := []FleetAgent{{ID: "a", Name: "Active", Phase: "working"}}
	k := InkOf("ink", false)
	tt := ui.NewTester(func(c *ui.Context) { s.fullPager(c, k, crew, 1180, 10) }, 1180, 60)
	settle(tt)
	r, ok := tt.Find("Active")
	if !ok {
		t.Fatal("no active pager button")
	}
	if n := countNear(tt, r, k.Ink); n < 100 {
		t.Fatalf("active pager button must draw an ink pill: %d ink pixels", n)
	}
}

// Every face that can say working or waiting is drawn through inkFace or
// agentFace (face_live.go). A plain Avatar(c, FaceOf(…)) is allowed only for a
// face that is idle by construction.
func TestEveryMovingFaceIsDrawnLive(t *testing.T) {
	files, _ := filepath.Glob("*.go")
	call := regexp.MustCompile(`\bAvatar\(c, FaceOf\(.*\)`)
	idle := regexp.MustCompile(`FaceOf\([^()]*(\([^()]*\)[^()]*)*, "idle", `)
	var bad []string
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || f == "face_live.go" || f == "m15_face.go" || f == "look.go" {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for i, line := range strings.Split(string(b), "\n") {
			if call.MatchString(line) && !idle.MatchString(line) {
				bad = append(bad, f+":"+itoa(i+1)+": "+strings.TrimSpace(line))
			}
		}
	}
	if len(bad) > 0 {
		t.Fatalf("still faces for a status that moves (use inkFace or agentFace):\n%s", strings.Join(bad, "\n"))
	}
}
