package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// TRUE FULL SCREEN (owner 12-20: a borderless full screen): the page alone, edge to edge —
// no address, no New tab, the whole window — and the window's own full screen with it, given back
// on Esc. The panel under a transcript carries the card's round keys: open in full, full screen, close.
func TestArtifactTrueFullScreen(t *testing.T) {
	fx := loadFixture(t)
	var canvas map[string]any
	if err := json.Unmarshal(fx.Canvas, &canvas); err != nil {
		t.Fatal(err)
	}
	for _, n := range canvas["nodes"].([]any) {
		if node := n.(map[string]any); node["id"] == "rr-browser" {
			node["tabs"] = []any{map[string]any{"id": "tab-a", "url": "https://example.com/", "title": "Example Domain"}}
			node["activeTabId"] = "tab-a"
			node["url"] = "https://example.com/"
		}
	}
	fx.Canvas, _ = json.Marshal(canvas)
	src := &p2MacCasts{accountSource: &accountSource{fx: fx}, front: "tab-a"}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 256)
	var asked []bool
	s := &Store{}
	s.WinFull = &WindowFull{Set: func(on bool) { asked = append(asked, on) }}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	const ww, wh = 1180, 760
	tt := ui.NewTester(s.View, ww, wh)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	poll("the fleet", func() bool {
		ws := s.openWorkspace()
		return ws != nil && len(ws.Agents) > 0
	})
	s.openFull("rr-checker")
	s.p2ToggleAttach("rr-checker", "rr-browser")
	poll("the page under Checker's transcript", func() bool { _, ok := tt.Find("Release notes's page"); return ok })
	shelfShot(tt, "art-panel.png")
	for _, label := range []string{"New tab", "Open Release notes in full", "Full screen", "Close Release notes"} {
		if _, ok := tt.Find(label); !ok {
			t.Errorf("the panel's head has no %q key", label)
		}
	}

	if err := tt.Click("Full screen"); err != nil {
		t.Fatal(err)
	}
	poll("the page alone over the window", func() bool {
		r, ok := tt.Find("Release notes's page")
		return ok && r.X == 0 && r.Y == 0 && r.W == ww && r.H == wh
	})
	shelfShot(tt, "art-truefull.png")
	for _, label := range []string{"Address: https://example.com/", "New tab"} {
		if _, ok := tt.Find(label); ok {
			t.Errorf("true full screen still shows %q", label)
		}
	}
	if _, ok := tt.Find("Exit full screen"); !ok {
		t.Error("no way out of full screen")
	}
	if len(asked) != 1 || !asked[0] {
		t.Fatalf("the window was asked %v, want [true]", asked)
	}
	s.WindowFullChanged(true)

	tt.Key(0, ui.KeyEscape)
	poll("back under the transcript", func() bool { return !s.browser.full })
	tt.Frame()
	if len(asked) != 2 || asked[1] {
		t.Fatalf("leaving did not give the window back: %v", asked)
	}
	s.WindowFullChanged(false)

	// The window's own full screen left (the green button) leaves the artifact's.
	if err := tt.Click("Full screen"); err != nil {
		t.Fatal(err)
	}
	poll("full screen again", func() bool { return s.browser.full && s.winFullMine })
	s.WindowFullChanged(true)
	s.WindowFullChanged(false)
	tt.Frame()
	if s.browser.full {
		t.Error("leaving the window's full screen left the page in full screen")
	}

	// Open in full: the panel folds and the artifact stands in full.
	if err := tt.Click("Open Release notes in full"); err != nil {
		t.Fatal(err)
	}
	poll("the artifact in full", func() bool { return s.item == "rr-browser" })
	if s.deep.arts.open != "" {
		t.Error("the panel stayed open under the transcript")
	}
	shelfShot(tt, "art-sheet.png")
}

// A note goes full screen from its sheet's head too: the note alone, read in a column, over the window.
func TestNoteTrueFullScreen(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 1280)
	s.openItem("rr-note")
	settle()
	if err := tt.Click("Full screen"); err != nil {
		t.Fatal(err)
	}
	settle()
	r, ok := tt.Find("Note: release-checklist")
	if !ok || r.X != 0 || r.Y != 0 || r.W != 1280 {
		t.Fatalf("the note is not alone over the window: %v %v", r, ok)
	}
	shelfShot(tt, "note-truefull.png")
	tt.Key(0, ui.KeyEscape)
	settle()
	if s.browser.full || s.item != "rr-note" {
		t.Fatalf("Esc: full = %v, item = %q (want the sheet back)", s.browser.full, s.item)
	}
}
