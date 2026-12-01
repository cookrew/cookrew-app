package app

import (
	"context"
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// P2's references: the prompt's own states (a new agent, who, the model
// list), the full view's log look, and an agent's sheet with its artifacts.
// Shot from the renderer on the fixture by native/parity/ref-p2.mjs.
//
//	go test ./app -run P2Parity -v

// p2DeskSource is the fixture's source with the reference's screen picker (see parityDeskSource).
type p2DeskSource struct {
	*accountSource
	source.UseDesk
}

// p2Store is the demo cast at its agents stop, as the fixture leaves it, and a
// settle that renders a frame and applies what the loaders found meanwhile.
func p2Store(t *testing.T) (*Store, func()) {
	t.Helper()
	fx := loadFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	// The reference page's bridge has the screen picker: the head carries Remote desktop.
	src := p2DeskSource{accountSource: &accountSource{fx: fx}}
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: src, ctx: ctx,
		update: func(fn func()) { updates <- fn }}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	var canvas Workspace
	json.Unmarshal(fx.Canvas, &canvas)
	s.Workspace = &canvas
	// The reference's routing read-out (scripts/site-demo/fixture/seed.ts · cleanRoute): online,
	// group/default the default, two groups and one local model.
	def := "group/default"
	group := func(id, name string) RouteModel {
		return RouteModel{ID: id, DisplayName: name, OwnedBy: "magpie", Group: true, Reasoning: true, Levels: []string{"low", "medium", "high"}}
	}
	cw := 32000.0
	s.routing = &routing{state: &RouteState{Status: "online", DefaultModel: &def, Models: []RouteModel{
		group("group/default", "default"), group("group/review", "review"),
		{ID: "ollama/qwen3:32b", DisplayName: "qwen3:32b", OwnedBy: "ollama", Levels: []string{}, ContextWindow: &cw},
	}}, read: true, available: true}
	// The reference's desktop has an ear, so the box draws its mic.
	s.pr.ear.asked, s.pr.ear.avail = true, true
	settle := func() {
		for len(updates) > 0 {
			(<-updates)()
		}
	}
	return s, settle
}

// p2Crop compares one more part of a frame p2Draw already wrote (parity/out/<name>.png).
func p2Crop(t *testing.T, name string, crop image.Rectangle, what string, mean, off float64) {
	t.Helper()
	got, err := readPNG(filepath.Join("..", "parity", "out", name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p2-"+name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	m, o, _ := compare(got.(sub).SubImage(crop), ref.(sub).SubImage(crop))
	t.Logf("%s %s %v mean |Δ| %.2f / 255, %.1f%% off", name, what, crop, m, o*100)
	if m > mean || o > off {
		t.Errorf("%s %s drifted: mean %.2f off %.3f", name, what, m, o)
	}
}

// p2DrawAt compares a frame the caller has already made (a hover, a key) with the reference.
func p2DrawAt(t *testing.T, s *Store, view *ui.Tester, name string, crop image.Rectangle, mean, off float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	view.Frame()
	got := view.Image()
	writePNG(t, filepath.Join(out, name+".png"), got)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p2-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p2.mjs", name, err)
	}
	type subImager interface {
		SubImage(image.Rectangle) image.Image
	}
	m, o, diff := compare(got.SubImage(crop), ref.(subImager).SubImage(crop))
	writePNG(t, filepath.Join(out, name+"-diff.png"), diff)
	t.Logf("%-9s %v mean |Δ| %.2f / 255, %.1f%% of pixels off by more than 32", name, crop, m, o*100)
	if m > mean || o > off {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/%s-diff.png",
			name, m, mean, o*100, off*100, name)
	}
}

// p2Draw renders the store (a first frame notes what the second reads) and
// compares a crop of it with the reference.
func p2Draw(t *testing.T, s *Store, settle func(), name string, crop image.Rectangle, mean, off float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	time.Sleep(50 * time.Millisecond)
	settle()
	view.Frame()
	got := view.Image()
	writePNG(t, filepath.Join(out, name+".png"), got)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p2-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p2.mjs", name, err)
	}
	type subImager interface {
		SubImage(image.Rectangle) image.Image
	}
	g := got.SubImage(crop)
	r := ref.(subImager).SubImage(crop)
	m, o, diff := compare(g, r)
	writePNG(t, filepath.Join(out, name+"-diff.png"), diff)
	t.Logf("%-9s %v mean |Δ| %.2f / 255, %.1f%% of pixels off by more than 32", name, crop, m, o*100)
	if m > mean || o > off {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/%s-diff.png",
			name, m, mean, o*100, off*100, name)
	}
}

func TestP2Parity(t *testing.T) {
	t.Run("attach", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-planner")
		s.p2ToggleAttach("rr-planner", "rr-note") // its thumb pressed (AgentArtifacts → attachView.toggle)
		p2Draw(t, s, settle, "attach", image.Rect(21, 129, 1159, 653), 4.5, 0.06)
	})
	t.Run("sent", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		// What a send leaves (prompt_state.go · the toast): the words over the box for their moment.
		s.pr.toast = &sentToast{"Reviewer", "ship it", time.Now()}
		p2Draw(t, s, settle, "sent", image.Rect(510, 655, 670, 697), 4.5, 0.06) // the toast and its lift
	})
	t.Run("wait", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-planner")
		p2Draw(t, s, settle, "wait", image.Rect(110, 495, 630, 700), 4.5, 0.06)
	})
	t.Run("arts", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-checker")
		p2Draw(t, s, settle, "arts", image.Rect(958, 129, 1159, 653), 4.5, 0.06)
	})
	t.Run("who", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		// The reference's bridge lists the demo's harnesses (demo-api.ts · listPresets).
		s.pr.presetsAsked, s.pr.presets = true, p2Presets
		s.pr.who = true
		p2Draw(t, s, settle, "who", image.Rect(110, 252, 410, 692), 4.5, 0.06)
	})
	t.Run("wholog", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		// The newer harnesses, whose rows wear their vendors' marks (HarnessGlyph; ref-p2.mjs · patches).
		s.pr.presetsAsked, s.pr.presets = true, p2LogoPresets
		s.pr.who = true
		p2Draw(t, s, settle, "wholog", image.Rect(110, 252, 410, 692), 4.5, 0.06)
		// Each logo over its own 18px box (HarnessGlyph · .pf-harness-glyph).
		for i, y := range []int{526, 564, 602, 640} {
			p2Crop(t, "wholog", image.Rect(130, y, 148, y+18), p2LogoPresets[i].Name, 4.5, 0.06)
		}
	})
	t.Run("tune", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openPrompt()
		s.pr.tuneOpen = true
		p2Draw(t, s, settle, "tune", image.Rect(280, 245, 465, 750), 4.5, 0.06)
	})
	t.Run("log", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		s.look = LookLog
		p2Draw(t, s, settle, "log", image.Rect(14, 63, 1166, 656), 4.5, 0.06)
	})
	t.Run("newagent", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openPrompt()
		p2Draw(t, s, settle, "newagent", image.Rect(100, 695, 1080, 755), 4.5, 0.06)
	})
}

// p2LogoPresets are the harnesses with their own artwork, then Shell (ref-p2.mjs · patches.wholog).
var p2LogoPresets = []source.Preset{
	{Name: "Antigravity CLI", Command: "agy"},
	{Name: "Devin", Command: "devin"},
	{Name: "DeepSeek Harness", Command: "dsh"},
	{Name: "Alma", Command: "alma"},
	{Name: "Shell", Command: ""},
}

// p2Presets is the demo bridge's harness list (demo-api.ts · listPresets).
var p2Presets = []source.Preset{
	{Name: "Claude Code", Command: "claude --permission-mode bypassPermissions"},
	{Name: "Codex", Command: "codex"},
	{Name: "OpenCode", Command: "opencode"},
	{Name: "Pi", Command: "pi"},
	{Name: "Shell", Command: ""},
}
