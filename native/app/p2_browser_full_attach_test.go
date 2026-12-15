package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// FULL SCREEN FROM AN AGENT'S PAGE (the owner's report, 12-02 23:39): the page
// open under an agent's transcript (AttachPanel.tsx · BrowserSlot) comes over
// the whole window on Full screen, as its own sheet's does (BrowserLayer.tsx ·
// embedded 'full'), and Esc brings it back under the transcript. Before, only
// the sheet's page could: the panel said "Full screen", nothing covered the
// window, and the Esc that ends it was never drawn — stuck until the page closed.
func TestP2FullScreenFromAnAgentsPage(t *testing.T) {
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
	s := &Store{}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 760)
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
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exitShown := func() bool { _, ok := tt.Find("Exit full screen"); return ok }

	// Checker's page, with the page its browser card holds open under the transcript.
	poll("the fleet", func() bool {
		if ws := s.openWorkspace(); ws != nil {
			for _, a := range ws.Agents {
				if a.ID == "rr-checker" {
					return true
				}
			}
		}
		return false
	})
	s.openFull("rr-checker")
	s.p2ToggleAttach("rr-checker", "rr-browser")
	poll("the page under Checker's transcript", func() bool { _, ok := tt.Find("Release notes's page"); return ok })
	in, _ := tt.Find("Release notes's page")

	// Full screen: the page over the whole window, its chrome saying how to leave.
	must(tt.Click("Full screen"))
	poll("the page over the window", func() bool {
		r, ok := tt.Find("Release notes's page")
		// Taller by far: under the transcript it had the body's lower half (owner 12-15: the
		// sheet has no artifacts column, so it is nearly the window's width already).
		return ok && exitShown() && r.H > in.H+100
	})
	if s.full != "rr-checker" || s.deep.arts.open != "rr-browser" {
		t.Fatalf("full screen moved the agent's page: full %q, open %q", s.full, s.deep.arts.open)
	}

	// Esc: back under the transcript, the agent's page as it was.
	tt.Key(0, ui.KeyEscape)
	poll("back under the transcript", func() bool {
		r, ok := tt.Find("Release notes's page")
		return ok && !exitShown() && r.W < in.W+1 && r.W > in.W-1 && r.H < in.H+1
	})
	if s.full != "rr-checker" || s.deep.arts.open != "rr-browser" || s.browser.full {
		t.Fatalf("Esc left more than full screen: full %q, open %q, browser.full %v", s.full, s.deep.arts.open, s.browser.full)
	}

	// The agent's page closing ends a full screen with it: nothing is left over the window.
	must(tt.Click("Full screen"))
	poll("full screen again", exitShown)
	s.openFull("")
	poll("full screen gone with the page", func() bool { return !exitShown() && !s.browser.full })
}
