package app

import (
	"errors"
	"sync/atomic"
	"testing"
)

// A7 · CardMenu.tsx · WorkdirPane's Browse…: the desktop's folder picker
// (dir:pick → mygo Dialog.Open, wired in main.go as Store.PickWorkspaceFolder);
// a folder picked moves the agent there (terminal:set-cwd), a cancelled pick
// leaves the pane as it was and not busy, a picker that fails says why.
func TestP4CardMenuBrowse(t *testing.T) {
	r := newCardsRig(t)
	var asked atomic.Int32
	answer := make(chan struct {
		dir string
		err error
	}, 1)
	r.s.PickWorkspaceFolder = func() (string, error) {
		asked.Add(1)
		a := <-answer
		return a.dir, a.err
	}
	face := ""
	for _, a := range r.s.openWorkspace().Agents {
		if a.ID == "rr-planner" {
			face = a.Name + ", " + StatusWord(InkStatus(a.Phase))
		}
	}
	open := func() {
		r.pump("the face", func() bool { _, ok := r.tt.Find(face); return ok })
		if err := r.tt.RightClick(face); err != nil {
			t.Fatal(err)
		}
		r.tt.Frame()
		r.click("WORKDIR ~/release-room")
		r.see("Browse…")
	}
	reply := func(dir string, err error) {
		answer <- struct {
			dir string
			err error
		}{dir, err}
	}

	// Cancelled: nothing moves, the pane is usable again.
	open()
	r.click("Browse…")
	r.see("Respawning…")
	reply("", nil)
	r.pump("the cancelled pick to settle", func() bool { return r.s.cards.menu != nil && !r.s.cards.menu.busy })
	if r.src.has("cwd rr-planner") {
		t.Fatal("a cancelled pick moved the agent")
	}

	// The picker fails: its words under the list.
	r.click("Browse…")
	reply("", errors.New("the folder could not be opened"))
	r.see("the folder could not be opened")

	// Picked: the agent moves there and the menu closes.
	r.click("Browse…")
	reply("/Users/someone/elsewhere", nil)
	r.called("cwd rr-planner /Users/someone/elsewhere")
	r.pump("the menu to close after the move", func() bool { return r.s.cards.menu == nil })
	if n := asked.Load(); n != 3 {
		t.Fatalf("the picker was asked %d times, want 3", n)
	}

	// The phone (no picker) has no Browse….
	r.s.PickWorkspaceFolder = nil
	open2 := func() {
		if err := r.tt.RightClick(face); err != nil {
			t.Fatal(err)
		}
		r.tt.Frame()
		r.click("WORKDIR ~/release-room")
		r.see("Moving respawns the agent in the new directory, with its session and checkpoints intact.")
	}
	open2()
	if r.tt.HasText("Browse…") {
		t.Fatal("Browse… offered with no picker")
	}
}
