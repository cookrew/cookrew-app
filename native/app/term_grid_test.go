package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The browser's grid, tested on the desktop: it draws the pane's frame,
// sizes to it, encodes keys as the program's mode asks, and scrolls back.
func TestGridTerminal(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	keys := make(chan termKeys, 64)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var lt *liveTerm
	woke := make(chan struct{}, 64)
	lt = openTermWith(ctx, src, "t1", InkOf("ink", false), "ink", time.Time{}, keys, func() { woke <- struct{}{} },
		func(conn *termConn, th *TermThemeT, wake func()) (screen, error) { return newGrid(conn, th, wake), nil })
	defer lt.Close()
	deadline := time.After(3 * time.Second)
	for !strings.Contains(lt.Scr.Text(), "t1 is ready") {
		select {
		case <-woke:
		case <-deadline:
			t.Fatalf("screen %q", lt.Scr.Text())
		}
	}
	if cols, rows := lt.Scr.Size(); cols != 100 || rows != 30 {
		t.Fatalf("size %d×%d", cols, rows)
	}
	// Claude's cursor cell on paper is ink: reversed to the theme's ink background.
	// The reverse arrives with the frame that draws it, a moment after the words.
	g := lt.Scr.(*grid)
	var r []gridRun
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); {
		g.cells.RLock()
		r = g.runs(1, 100)
		g.cells.RUnlock()
		if len(r) > 0 && r[0].hasBG {
			break
		}
		select {
		case <-woke:
		case <-time.After(10 * time.Millisecond):
		}
	}
	if len(r) == 0 || !r[0].hasBG || r[0].bg != ui.RGB(45, 42, 32) {
		t.Errorf("the cursor cell: %+v", r)
	}

	view := ui.NewTester(func(c *ui.Context) { lt.Scr.View(c, "term") }, 900, 500)
	if !view.HasText("t1") {
		t.Errorf("drawn: %q", view.Texts())
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(view.Click("term"))
	view.Type("ls")
	view.Key(0, ui.KeyEnter)
	view.Key(0, ui.KeyUp)
	view.Key(ui.Ctrl, ui.KeyC)
	got := ""
	for !strings.Contains(got, "\x03") {
		select {
		case k := <-keys:
			got += k.data
		case <-time.After(2 * time.Second):
			t.Fatalf("keys %q", got)
		}
	}
	if got != "ls\r\x1b[A\x03" {
		t.Errorf("keys %q", got)
	}
	// Paste (Cmd+V, the Edit menu, a browser's paste event) types the clipboard's words into the
	// pane; before this the grid left the paste on the floor (owner's console, 12-19 audit).
	view.SetClipboard("echo pasted")
	view.Command("paste")
	pasted := ""
	for !strings.Contains(pasted, "echo pasted") {
		select {
		case k := <-keys:
			pasted += k.data
		case <-time.After(2 * time.Second):
			t.Fatalf("pasted %q", pasted)
		}
	}
	// The view asked the pane for the size it fits, once it typed (it owns the size).
	time.Sleep(50 * time.Millisecond)
	src.mu.Lock()
	resized := src.resized
	src.mu.Unlock()
	if len(resized) == 0 || resized[len(resized)-1][0] < 50 {
		t.Errorf("resized %v", resized)
	}
	_ = source.Hello{}
}
