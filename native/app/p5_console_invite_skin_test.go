package app

import (
	"context"
	"testing"

	"github.com/egoist/mygo/ui"

	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
)

func TestP5InviteMarkClearsTheLead(t *testing.T) {
	for _, width := range []int{390, 1180} {
		k := InkOf("ink", false)
		tt := ui.NewTester(func(ctx *ui.Context) {
			p5InviteView(ctx, k, p5InviteState{kind: "loading"}, false, false, "", 1.79e12,
				func() {}, func() {}, func() {}, func() {}, func() {})
		}, width, 760)
		tt.Frame()
		mark, markOK := tt.Find(ProductName)
		lead, leadOK := tt.Find("Opening the invite…")
		if !markOK || !leadOK {
			t.Fatalf("width %v: missing mark or lead", width)
		}
		if mark.Y+mark.H > lead.Y {
			t.Errorf("width %v: mark %v overlaps lead %v", width, mark, lead)
		}
	}
}

// THE SIGNED-OUT INVITE IN A SKIN'S FACE (Test Line #1, 0.7.15 point 5): the
// sentence over SIGN IN was a box one line tall and 266 wide, Chrome's serif
// width. In Glass's mono it wrapped, and the button covered its second line.
// The sentence is measured in the worn face; no gold (the button) may fall
// inside it, in any skin, with or without the line under the button.
func TestP5InviteSignInSentenceClearsTheButton(t *testing.T) {
	for _, skin := range []string{"glass", "poi", "ink"} {
		for _, line := range []string{"", "That sign-in did not finish. Try it again from here."} {
			k := InkOf(skinFrom(skin), skinNight(skinFrom(skin), true, false))
			draw := func(ctx *ui.Context) {
				p5InviteView(ctx, k, p5InviteState{kind: "signed-out"}, false, false, line, 1.79e12,
					func() {}, func() {}, func() {}, func() {}, func() {})
			}
			tt := ui.NewTester(draw, 1180, 760)
			tt.Frame()
			why, ok := tt.Find(p5SignInWhy)
			if !ok {
				t.Fatalf("%s: no %q", skin, p5SignInWhy)
			}
			img := tt.Image()
			gold := k.Gold
			for y := int(why.Y); y < int(why.Y+why.H); y++ {
				for x := int(why.X); x < int(why.X+why.W); x++ {
					c := img.RGBAAt(x, y)
					if glassNear(c.R, gold.R, 10) && glassNear(c.G, gold.G, 10) && glassNear(c.B, gold.B, 10) {
						t.Fatalf("%s (line %q): the Sign in button covers the sentence at %d,%d (sentence %v)", skin, line, x, y, why)
					}
				}
			}
			if line != "" {
				under, ok := tt.Find(line)
				if !ok {
					t.Fatalf("%s: no line under the button", skin)
				}
				if under.Y < why.Y+why.H {
					t.Errorf("%s: the line under the button (%v) climbs over the sentence (%v)", skin, under, why)
				}
			}
		}
	}
}

// THE CONSOLE'S PAGES IN EVERY SKIN'S FACE (Theme QA, 0.7.15): every row of the
// invite and pair pages was a box of the serif's height. A line the worn face
// wraps further spills out of its box onto the next row, or past its card. So, in
// each state and skin, no text may cross another element's edge: two boxes may sit
// apart or one inside the other, never half over each other.
func TestP5ConsolePagesKeepTheirLinesInEveryFace(t *testing.T) {
	was := p5PairNow
	p5PairNow = func() float64 { return p5PairClock }
	t.Cleanup(func() { p5PairNow = was })
	long := p4RoomView{ID: "r3", Account: "release-engineering", Workspace: "Quarterly release room", Owner: "release-engineering"}
	room := p4RoomView{ID: "r1", Account: "drej", Workspace: "Ops", Owner: "drej"}
	for _, skin := range []string{"glass", "poi", "ink"} {
		k := InkOf(skinFrom(skin), skinNight(skinFrom(skin), true, false))
		invites := []struct {
			name, line string
			state      p5InviteState
			signed     bool
		}{
			{"loading", "", p5InviteState{kind: "loading"}, false},
			{"signed-out", "", p5InviteState{kind: "signed-out"}, false},
			{"signed-out-line", "That sign-in did not finish. Try it again from here.", p5InviteState{kind: "signed-out"}, false},
			{"preview", "", p5InviteState{kind: "preview", room: room, expires: 1.79e12}, true},
			{"preview-long", "", p5InviteState{kind: "preview", room: long, expires: 1.79e12, line: p5InviteLimited}, true},
			{"already", "", p5InviteState{kind: "already", room: p4RoomView{ID: "r2", Account: "mira", Workspace: "Docs Site", Owner: "mira"}, expires: 1.79e12}, true},
			{"joined", "", p5InviteState{kind: "joined", room: room}, true},
			{"expired", "", p5InviteState{kind: "expired"}, true},
			{"ended", "", p5InviteState{kind: "ended"}, true},
			{"unknown", "", p5InviteState{kind: "unknown"}, true},
			{"failed", "", p5InviteState{kind: "failed", line: p5InviteLimited}, true},
		}
		for _, c := range invites {
			state, signed, line := c.state, c.signed, c.line
			tt := ui.NewTester(func(ctx *ui.Context) {
				p5InviteView(ctx, k, state, signed, false, line, 1.79e12, func() {}, func() {}, func() {}, func() {}, func() {})
			}, 1180, 760)
			tt.Frame()
			noTextCrosses(t, skin+" invite "+c.name, tt)
		}
		pairs := []struct {
			name  string
			code  string
			in    bool
			stage *p5PairStage
		}{
			{"asking", "", false, nil},
			{"asking-in", "K7QM-3XRA", true, nil},
			{"problem", "k7qm3xra", true, &p5PairStage{kind: "problem", message: p5PageRate(60), action: "retry", waitUntil: 1e15}},
			{"problem-long", "k7qm3xra", true, &p5PairStage{kind: "problem", message: p5PageBadCode, action: "retry"}},
			{"checking", "", true, &p5PairStage{kind: "checking"}},
			{"joining", "", true, &p5PairStage{kind: "joining"}},
			{"finding", "", true, &p5PairStage{kind: "finding"}},
			{"done", "", true, &p5PairStage{kind: "done"}},
			{"words", "", true, &p5PairStage{kind: "words", words: []string{"amber", "canyon", "lantern", "meadow", "quartz", "harbor"}}},
		}
		for _, c := range pairs {
			reg := consoletest.NewRegistry(t)
			ctx, cancel := context.WithCancel(context.Background())
			app := loadPairPage(t, ctx, reg, c.in)
			app.Skin = skin
			tt := ui.NewTester(app.PairView, 1180, 760)
			tt.Frame()
			if c.in {
				app.C.Session.Joined("tok", 1e15, "fixture", "dev")
			}
			app.p5Pair = p5PairPage{code: c.code, stage: c.stage}
			tt.Frame()
			noTextCrosses(t, skin+" pair "+c.name, tt)
			cancel()
		}
	}
}

// noTextCrosses fails when two shown elements cross each other's edge (more
// than half a pixel over it, without one holding the other): a line spilling out
// of its box lands half over the next row, the button under it, or its card's edge.
func noTextCrosses(t *testing.T, where string, tt *ui.Tester) {
	t.Helper()
	var all []ui.AccessInfo
	for _, a := range tt.AccessAll() {
		if a.Bounds.W > 0 && a.Bounds.H > 0 {
			all = append(all, a)
		}
	}
	if len(all) < 2 {
		t.Fatalf("%s: only %d elements shown", where, len(all))
	}
	const slack = 0.5
	inside := func(a, b ui.Rect) bool {
		return a.X >= b.X-slack && a.Y >= b.Y-slack && a.X+a.W <= b.X+b.W+slack && a.Y+a.H <= b.Y+b.H+slack
	}
	for i, a := range all {
		for _, b := range all[i+1:] {
			w := min(a.Bounds.X+a.Bounds.W, b.Bounds.X+b.Bounds.W) - max(a.Bounds.X, b.Bounds.X)
			h := min(a.Bounds.Y+a.Bounds.H, b.Bounds.Y+b.Bounds.H) - max(a.Bounds.Y, b.Bounds.Y)
			if w <= slack || h <= slack || inside(a.Bounds, b.Bounds) || inside(b.Bounds, a.Bounds) {
				continue
			}
			t.Errorf("%s: %q %v crosses %q %v", where, a.Name, a.Bounds, b.Name, b.Bounds)
		}
	}
}
