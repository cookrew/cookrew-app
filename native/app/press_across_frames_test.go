package app

import (
	"context"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// A PRESS OUTLIVES THE FRAME IT LANDED ON. MyGo hit-tests a press against the
// frame drawn, and the next pass hands the click to the element built with the
// id it hit; an element's id is its parent's and its place among its siblings
// (Context.Key aside). So a view whose shape changes between the press and the
// pass that reads it — a box drawn only while the zoom walks, a wrapper only
// while a page fades — moves the button's id and the click goes to nobody: the
// "click lands on the button, the handler never runs" reports. A person's
// press takes ~100 ms; a walk that ends inside it is ordinary.

// heldAcross presses label in the frame drawn now, lets change() alter the
// store (the walk ending, typically), and releases there.
func heldAcross(t *testing.T, tt *ui.Tester, label string, change func()) {
	t.Helper()
	b, ok := tt.Find(label)
	if !ok {
		t.Fatalf("no %q: %q", label, tt.Texts())
	}
	x, y := b.X+b.W/2, b.Y+b.H/2
	tt.Press(x, y)
	change()
	tt.Release(x, y)
	tt.Frame()
}

// walkFrozen puts the zoom on the way to the store's stop, v along its path,
// held there.
func walkFrozen(t *testing.T, r *deskRun, v float64) {
	t.Helper()
	r.s.m15Aim()
	r.tt.Frame()
	r.s.m15.freeze = true
	r.s.m15.m.V = v
	r.tt.Frame()
	if !r.s.m15Moving() {
		t.Fatalf("not between stops: v=%v target=%v", r.s.m15.m.V, r.s.m15.m.Target().V)
	}
}

// walkLands ends the walk where it was going.
func walkLands(r *deskRun) {
	r.s.m15.freeze = false
	r.s.m15.m.V = r.s.m15.m.Target().V
}

// The dock's stops, pressed as the walk into the crew lands.
func TestPressDockAsTheWalkEnds(t *testing.T) {
	r, cancel := runDesk(t, newDeskSource(t, true))
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	aCrew(r.s)
	r.s.goStop(StopAgents)
	walkFrozen(t, r, 0.6)
	heldAcross(t, r.tt, "workspaces", func() { walkLands(r) })
	if r.s.stop != StopWorkspaces {
		t.Fatalf("the press on workspaces was lost: stop %v", r.s.stop)
	}
}

// A tile's door, pressed while the workspaces page fades in and released at rest.
func TestPressTileAsThePageArrives(t *testing.T) {
	r, cancel := runDesk(t, newDeskSource(t, true))
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	ws := aCrew(r.s)
	r.s.goStop(StopDevices)
	r.s.m15Aim()
	r.s.m15.m.V = -2
	r.tt.Frame()
	r.s.goStop(StopWorkspaces)
	walkFrozen(t, r, -1.5)
	if op := r.s.m15PageOpacity(StopWorkspaces) * float32(r.s.m15Cut()); op >= 1 {
		t.Fatalf("the page is not fading at -1.5: %v", op)
	}
	heldAcross(t, r.tt, "Open M15 agents", func() { walkLands(r) })
	if r.s.stop != StopAgents || r.s.open != ws {
		t.Fatalf("the press on the tile's door was lost: stop %v open %q", r.s.stop, r.s.open)
	}
}

// The same presses with nothing changing under them: they always worked.
func TestPressDockMidWalk(t *testing.T) {
	r, cancel := runDesk(t, newDeskSource(t, true))
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	aCrew(r.s)
	r.s.goStop(StopAgents)
	walkFrozen(t, r, 0.6)
	heldAcross(t, r.tt, "workspaces", func() {})
	if r.s.stop != StopWorkspaces {
		t.Fatalf("the press on workspaces was lost: stop %v", r.s.stop)
	}
}

// The dock at rest, pressed as a line comes up over the stage (a read that
// failed, s.Err): the line is the stage's child ahead of the dock.
func TestPressDockAsALineComesUp(t *testing.T) {
	r, cancel := runDesk(t, newDeskSource(t, true))
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	aCrew(r.s)
	r.s.goStop(StopAgents)
	walkFrozen(t, r, 0.6)
	walkLands(r)
	r.tt.Frame()
	heldAcross(t, r.tt, "workspaces", func() { r.s.Err = "Cannot read workspaces" })
	if r.s.stop != StopWorkspaces {
		t.Fatalf("the press on workspaces was lost: stop %v", r.s.stop)
	}
}

// A panel's control, pressed as an event's toast comes in: the toasts are the
// window's overlays ahead of every panel (view.go · window).
func TestPressPanelAsAToastComesIn(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 16)
	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, Link: "live", Workspace: &Workspace{}, src: &boardTestSource{}, ctx: ctx,
		update: func(fn func()) { updates <- fn }}
	tt := ui.NewTester(s.View, 1180, 760)
	for _, label := range []string{"More", "Activity…"} {
		if err := tt.Click(label); err != nil {
			t.Fatal(err)
		}
	}
	for !tt.HasText("2 events") {
		select {
		case fn := <-updates:
			fn()
			tt.Frame()
		case <-ctx.Done():
			t.Fatalf("activity: %q", tt.Texts())
		}
	}
	heldAcross(t, tt, "Close", func() {
		s.addEventToast(cookrewEvent{Type: "browser.created", EntityName: "Docs", WorkspaceName: "Side"}, time.Now().UnixMilli())
	})
	if s.inspector != nil || s.metrics != nil {
		t.Fatalf("the press on Close was lost: %q", tt.Texts())
	}
}

// The card's Send, pressed as its canvas card is read (the cwd row under the
// name comes or goes with it): the reply still goes.
func TestPressCardSendAsItsFolderComes(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	for !(s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil && len(s.Activity) > 0) {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("no crew")
		}
	}
	tt := ui.NewTester(s.View, 1180, 760)
	if err := tt.Click("Reviewer, working"); err != nil {
		t.Fatal(err)
	}
	*s.draftOf("rr-reviewer") = "ship it"
	tt.Frame()
	card := s.itemCard("rr-reviewer")
	if card == nil {
		t.Fatal("no canvas card for the reviewer")
	}
	was := card.Cwd
	heldAcross(t, tt, "Send", func() {
		if was == "" {
			card.Cwd = "/tmp/reviewer"
		} else {
			card.Cwd = ""
		}
	})
	for i := 0; i < 100; i++ {
		src.mu.Lock()
		n := len(src.typed)
		src.mu.Unlock()
		if n > 0 {
			return
		}
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	t.Fatalf("the press on Send was lost (cwd %q → %q)", was, card.Cwd)
}
