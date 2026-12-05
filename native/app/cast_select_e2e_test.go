//go:build !js

package app

import (
	"context"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// DRAG-SELECT ON THE DESKTOP, END TO END (owner 2026-12-05: text in a browser
// card's page cannot be selected). The Tester drags across the card's page as
// a hand does — press, a move a frame, release — through the real owner line
// to a real cookrewd and its headless Chrome; the page writes what is selected
// into its own title, read from that Chrome (p2PageTitle).
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./app -run CastDragSelectsAgainstRealCookrewd -v
func TestCastDragSelectsAgainstRealCookrewd(t *testing.T) {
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
	var base string
	t.Cleanup(func() {
		if base != "" {
			p2NoChromeLeft(t, base)
		}
	})
	owner, dir := guestDaemon(t, repo, 18701, []string{"COOKREW_INTERACTIVE_BROWSER=1"}, nil)
	base = dir
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second*testSlow)
	defer cancel()
	page := "data:text/html," + url.PathEscape(`<title>ready</title><body style="margin:0;font:28px sans-serif">
<p style="margin:0;padding:120px 40px">Select these words by dragging across them</p>
<script>document.addEventListener('selectionchange',()=>{const s=getSelection().toString();if(s)document.title='sel:'+s})</script>`)
	tab := map[string]any{"id": "t1", "url": page, "title": ""}
	if _, err := owner.AddNode(ctx, map[string]any{"kind": "browser", "id": "p2-full", "name": "Select QA", "url": page,
		"tabs": []any{tab}, "activeTabId": "t1", "position": map[string]any{"x": 0, "y": 0}, "size": map[string]any{"width": 720, "height": 560}}); err != nil {
		t.Fatal(err)
	}
	updates := make(chan func(), 512)
	s := &Store{}
	s.Run(ctx, owner, func(fn func()) { updates <- fn })
	view := ui.NewTester(s.View, 1180, 760)
	wait := func(what string, ready func() bool) {
		t.Helper()
		deadline := time.NewTimer(45 * time.Second * testSlow)
		defer deadline.Stop()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(50 * time.Millisecond):
			case <-deadline.C:
				t.Fatalf("waiting for %s: cast=%+v, title=%q", what, s.cast, p2PageTitle(base))
			}
			view.Frame()
		}
	}
	// A frame's worth of the line: what came in, then a build, as the window does between two moves.
	frame := func() {
		end := time.After(16 * time.Millisecond)
		for {
			select {
			case fn := <-updates:
				fn()
			case <-end:
				view.Frame()
				return
			}
		}
	}
	wait("the card on the canvas", func() bool { return s.itemCard("p2-full") != nil })
	s.goStop(StopArtifacts)
	wait("the card opened by a press", func() bool {
		if s.first != nil {
			s.first.away = true
		}
		if s.item != "p2-full" {
			_ = view.Click("browser: Select QA")
		}
		return s.item == "p2-full"
	})
	wait("the page, live at the view's size", func() bool {
		v := s.cast
		return v != nil && v.frame != nil && v.canDrive() && v.w == v.asked.cols && v.h == v.asked.rows
	})
	wait("the page loaded", func() bool { return p2PageTitle(base) == "ready" })
	box, ok := view.Find("Select QA's page")
	if !ok {
		t.Fatal("missing the page")
	}
	// The words stand 120 down and 40 in on the page, which the view shows at 1:1.
	x0, y := box.X+44, box.Y+138
	view.Move(x0, y)
	frame()
	view.Press(x0, y)
	frame()
	for i := 1; i <= 12; i++ {
		view.Move(x0+float32(i)*25, y)
		frame()
	}
	view.Release(x0+300, y)
	frame()
	wait("the dragged words selected on the page", func() bool {
		return strings.HasPrefix(p2PageTitle(base), "sel:Select these")
	})
	// ⌘C is the menu's Copy (shell_desktop.go · RoleEditMenu): the page copies, and its words are this Mac's.
	view.SetClipboard("")
	view.Command("copy")
	wait("the selection on the clipboard", func() bool { return strings.HasPrefix(view.Clipboard(), "Select these") })
}
