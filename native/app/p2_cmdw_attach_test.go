package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// ⌘W ON A PAGE IN FULL SCREEN FROM AN AGENT'S PAGE (real-device QA, 12-03):
// App.tsx · cmdWRef closes the zoomed browser's active tab when it has more than
// one, wherever the browser is shown. CmdW only looked for the item sheet's
// card (s.item), which is "" when the page came from the panel under an agent's
// transcript, so ⌘W fell through and closed the agent's page under it, tabs and
// all. The menu's Close is CmdW itself (TestCmdWMenu holds that wiring).
func TestP2CmdWInFullScreenFromAnAgentsPage(t *testing.T) {
	fx := loadFixture(t)
	var canvas map[string]any
	if err := json.Unmarshal(fx.Canvas, &canvas); err != nil {
		t.Fatal(err)
	}
	for _, n := range canvas["nodes"].([]any) {
		if node := n.(map[string]any); node["id"] == "rr-browser" {
			node["tabs"] = []any{
				map[string]any{"id": "tab-a", "url": "https://example.com/", "title": "Example Domain"},
				map[string]any{"id": "tab-b", "url": "https://www.iana.org/help/example-domains", "title": "Example Domains"},
			}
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
	exitShown := func() bool { _, ok := tt.Find("Exit full screen"); return ok }
	tabs := func() int {
		card := s.itemCard("rr-browser")
		if card == nil {
			return -1
		}
		return len(browserTabs(*card))
	}

	// The canvas as well as the fleet: the page under the transcript is drawn from
	// the fleet, but ⌘W reads the card from the canvas (s.itemCard), and under load
	// the canvas can come after the fleet. ⌘W then finds no card and only ends the
	// full screen (gate, 2026-12-03: this test's tabs() met a nil card).
	poll("the fleet", func() bool {
		if s.itemCard("rr-browser") == nil {
			return false
		}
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
	if err := tt.Click("Full screen"); err != nil {
		t.Fatal(err)
	}
	poll("the page over the window", exitShown)

	// Two tabs: ⌘W closes the one in front, and the page stays over the window.
	if !s.CmdW() {
		t.Fatal("⌘W did nothing")
	}
	poll("the front tab closed", func() bool { return tabs() == 1 })
	if s.full != "rr-checker" || !s.browser.full || !exitShown() {
		t.Fatalf("⌘W closed more than the tab: full %q, browser.full %v", s.full, s.browser.full)
	}

	// One tab: ⌘W ends the full screen, and the agent's page is still there.
	s.CmdW()
	poll("out of full screen", func() bool { return !exitShown() && !s.browser.full })
	if s.full != "rr-checker" || tabs() != 1 {
		t.Fatalf("⌘W on the last tab: full %q, tabs %d", s.full, tabs())
	}

	// Then the agent's page, as before.
	s.CmdW()
	tt.Frame()
	if s.full != "" {
		t.Fatalf("⌘W did not close the agent's page: %q", s.full)
	}
}
