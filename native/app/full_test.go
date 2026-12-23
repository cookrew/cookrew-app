package app

import (
	"context"
	"image"
	"image/color"
	"image/draw"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// An agent in full: its terminal shows the pane, the prompt's keys and words
// reach it, the pager steps through the crew, and back is the crew.
func TestFullViewTerminal(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	// A hang detector, not a budget (see newCardsRig): 8 s, unscaled even under -race, failed it under load.
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	pump := func(what string, ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("waiting for %s", what)
			}
		}
	}
	pump("the crew", func() bool { return s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil })
	tt := ui.NewTester(s.View, 1180, 760)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(tt.Click("Open Reviewer, working")) // the bench's row, into its full view (the chat page)
	if s.full != "rr-reviewer" {
		t.Fatalf("full %q", s.full)
	}
	// It opens on the chat; the toggle goes to the log, then the agent's own terminal.
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	for _, want := range []string{"Read the v1.3 changelog and list what touches the public API", "2 tool calls", "CHAT"} {
		if !tt.HasText(want) {
			t.Errorf("chat: missing %q in %q", want, tt.Texts())
		}
	}
	must(tt.Click("Showing chat — switch to log"))
	must(tt.Click("Showing log — switch to live"))
	tt.Frame()
	for _, want := range []string{"WORKING", "agents", "Reviewer", "Release Room"} {
		if !tt.HasText(want) {
			t.Errorf("missing %q in %q", want, tt.Texts())
		}
	}
	if s.term == nil || s.term.Err != nil {
		t.Fatalf("terminal: %+v", s.term)
	}
	pump("the pane's frame", func() bool { tt.Frame(); return strings.Contains(s.term.Scr.Text(), "rr-reviewer is ready") })
	if cols, rows := s.term.Scr.Size(); cols != 100 || rows != 30 {
		t.Errorf("the screen is %d×%d, not the pane's 100×30", cols, rows)
	}

	must(tt.Click("Escape"))
	must(tt.Click("Prompt Reviewer"))
	tt.Type("ship it")
	tt.Key(0, ui.KeyEnter)
	pump("the keys", func() bool { src.mu.Lock(); defer src.mu.Unlock(); return len(src.typed) >= 3 })
	src.mu.Lock()
	got := strings.Join(src.typed, "|")
	src.mu.Unlock()
	// The words go on the agent's line as they are typed; the send (Reviewer runs Codex) puts its
	// box in whole and presses Enter on its own (live_line.go).
	if want := "rr-reviewer:ship it|rr-reviewer:" + rebuildKeys("ship it") + "|rr-reviewer:\r"; !strings.Contains(got, "rr-reviewer:\x1b") || !strings.Contains(got, want) {
		t.Fatalf("typed %q, want %q in it", got, want)
	}

	// Next settles the deck as a released drag does (deck.css · 360ms), then the next card is in front.
	must(tt.Click("Next"))
	pump("the next card", func() bool { tt.Frame(); return s.full == "rr-checker" })
	must(tt.Click("Planner"))
	if s.full != "rr-planner" {
		t.Fatalf("pip: %q", s.full)
	}
	must(tt.Click("Back to agents"))
	if s.full != "" || s.stop != StopAgents || s.term != nil {
		t.Fatalf("back: full %q stop %d", s.full, s.stop)
	}
}

// The full view's frame against the renderer's: the sheet, its head and
// tools, the pager, the prompt. The body is masked: the reference's demo
// pane has no terminal behind it.
func TestFullParity(t *testing.T) {
	fx := loadFixture(t)
	src := &accountSource{fx: fx}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: src, ctx: ctx, update: func(fn func()) { updates <- fn }}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	// The reference's desktop has an ear: the prompt draws the mic.
	s.pr.ear.asked, s.pr.ear.avail = true, true
	s.openFull("rr-reviewer")
	s.look = LookLive
	ui.Render(s.View, 1180, 760, 1)
	time.Sleep(200 * time.Millisecond)
	for len(updates) > 0 {
		(<-updates)()
	}
	got := ui.Render(s.View, 1180, 760, 1)
	writePNG(t, "../parity/out/full.png", got)
	parityOnMac(t)
	want, err := readPNG("../parity/ref/d-full.png")
	if err != nil {
		t.Skip(err)
	}
	// The chat look is its own test (TestChatParity): this one is the live look.
	// Mask the body (21,129)-(1159,653) in both.
	mask := func(img image.Image) *image.RGBA {
		m := image.NewRGBA(img.Bounds())
		draw.Draw(m, m.Bounds(), img, image.Point{}, draw.Src)
		draw.Draw(m, image.Rect(21, 129, 1159, 653), image.NewUniform(color.RGBA{251, 248, 241, 255}), image.Point{}, draw.Src)
		return m
	}
	mean, off, _ := compare(mask(got), mask(want))
	t.Logf("full       mean |Δ| %.2f / 255, %.1f%% of pixels off by more than 32", mean, off*100)
	if mean > 4.5 || off > 0.03 {
		t.Errorf("drift: mean %.2f off %.3f", mean, off)
	}
}

// The chat look against the renderer's, on the same transcript.
func TestChatParity(t *testing.T) {
	fx := loadFixture(t)
	src := &accountSource{fx: fx}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// As the window does: what the loaders find is applied on this thread, between frames.
	updates := make(chan func(), 16)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: src, ctx: ctx, update: func(fn func()) { updates <- fn }}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	s.openFull("rr-reviewer")
	// The reference's desktop has an ear: the prompt draws the mic.
	s.pr.ear.asked, s.pr.ear.avail = true, true
	ui.Render(s.View, 1180, 760, 1)
	for s.chat == nil || !s.chat.loaded {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(3 * time.Second):
			t.Fatal("the transcript did not load")
		}
	}
	// The reference is from before turns said when they were (chat_times.go): these say nothing.
	for i := range s.chat.blocks {
		s.chat.blocks[i].StartedAt, s.chat.blocks[i].EndedAt = 0, 0
	}
	for i := range s.chat.index {
		s.chat.index[i].StartedAt, s.chat.index[i].EndedAt = 0, 0
	}
	ui.Render(s.View, 1180, 760, 1)
	got := ui.Render(s.View, 1180, 760, 1)
	writePNG(t, "../parity/out/chat.png", got)
	parityOnMac(t)
	want, err := readPNG("../parity/ref/d-chat.png")
	if err != nil {
		t.Skip(err)
	}
	mean, off, _ := compare(got, want)
	t.Logf("chat       mean |Δ| %.2f / 255, %.1f%% of pixels off by more than 32", mean, off*100)
	// 2.89/255, 2.7% when it was last brought closer (2026-12-01).
	if mean > 3.3 || off > 0.034 {
		t.Errorf("drift: mean %.2f off %.3f", mean, off)
	}
}
