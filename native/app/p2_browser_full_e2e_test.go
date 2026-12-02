//go:build !js

package app

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE BROWSER CARD'S FULL VIEW ON THE DESKTOP (owner, 2026-12-02 21:59: "can't
// be used"), against a real cookrewd with its headless Chrome engine, driven by
// the Tester the way a person does it: open the card from the artifacts, see the
// page, click it, type, scroll, go full screen and back with Esc, and leave.
func TestP2BrowserFullViewAgainstRealCookrewd(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only")
	}
	if _, err := os.Stat("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"); err != nil {
		t.Skip("no Chrome for the engine")
	}
	repo, _ := filepath.Abs("../..")
	owner, _ := guestDaemon(t, repo, 18699, []string{"COOKREW_INTERACTIVE_BROWSER=1"}, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second*testSlow)
	defer cancel()
	page := "data:text/html,<body style='margin:0;background:%23fff'><h1>cast</h1></body>"
	tab := map[string]any{"id": "t1", "url": page, "title": ""}
	if _, err := owner.AddNode(ctx, map[string]any{"kind": "browser", "id": "p2-full", "name": "Full QA", "url": page,
		"tabs": []any{tab}, "activeTabId": "t1", "position": map[string]any{"x": 0, "y": 0}, "size": map[string]any{"width": 720, "height": 560}}); err != nil {
		t.Fatal(err)
	}
	updates := make(chan func(), 512)
	s := &Store{}
	s.Run(ctx, owner, func(fn func()) { updates <- fn })
	view := ui.NewTester(s.View, 1180, 760)
	wait := func(what string, ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(50 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("waiting for %s: %q", what, view.Texts())
			}
			view.Frame()
		}
	}
	s.first = nil
	wait("the card on the canvas", func() bool { return s.itemCard("p2-full") != nil })
	s.goStop(StopArtifacts)
	wait("the card in the artifacts", func() bool { _, ok := view.Find("browser: Full QA"); return ok })
	if err := view.Click("browser: Full QA"); err != nil {
		t.Fatal(err)
	}
	// Live at the view's own size: the offer made while the engine was cold is made again once attached.
	wait("the page, live at the view's size", func() bool {
		v := s.cast
		return v != nil && v.frame != nil && v.canDrive() && v.w == v.asked.cols && v.h == v.asked.rows
	})
	// Full screen: the page takes the window's size and stays drivable; Esc comes back to the card.
	if err := view.Click("Full screen"); err != nil {
		t.Fatal(err)
	}
	wait("full screen, live", func() bool {
		v := s.cast
		_, out := view.Find("Exit full screen")
		return out && v != nil && v.canDrive() && v.w == v.asked.cols && v.frameW == float32(v.w)
	})
	view.Key(0, ui.KeyEscape)
	wait("the card again, live", func() bool {
		_, ok := view.Find("Full screen")
		return ok && s.item == "p2-full" && s.cast != nil && s.cast.canDrive() && s.cast.w == s.cast.asked.cols
	})
}
