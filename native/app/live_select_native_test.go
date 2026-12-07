//go:build !js

package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// LIVE is the agent's terminal: a drag over its cells selects them and Cmd+C
// copies them, as xterm.js's selection does in TerminalOverlay.tsx. Owner,
// 12-04: LIVE's words could not be selected or copied either. herdr's attach
// stream asks for the mouse whatever runs in the pane (its mouse_capture), so
// every drag went to herdr, which neither selects nor hands a pane program's
// copy (OSC 52) back: measured on a herdr 0.9.5 session of its own.
func TestLiveTerminalSelectsAndCopies(t *testing.T) {
	src := &seedSource{accountSource: &accountSource{fx: loadFixture(t)}, asks: make(chan seedAsk, 16), ready: make(chan struct{})}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	})
	pump := func(what string, ok func() bool) {
		t.Helper()
		for !ok() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(10 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("waiting for %s", what)
			}
		}
	}
	pump("the crew", func() bool { return s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil })
	s.openFull("rr-reviewer")
	s.look = LookLive
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	if s.term == nil || s.term.Err != nil {
		t.Skipf("no terminal here: %v", s.term)
	}
	select {
	case <-src.ready:
	case <-ctx.Done():
		t.Fatal("the pane never attached")
	}
	src.stream.OnHello(source.Hello{Cols: 100, Rows: 30})
	// As herdr's attach stream starts: it takes the mouse, SGR encoded.
	src.stream.OnData("\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1015h\x1b[2J\x1b[Hfirst line of the pane\r\nSELECT ME FROM THE TERMINAL\r\n")
	g := s.term.Scr.(*ghostty)
	pump("the pane's words", func() bool { tt.Frame(); return strings.Contains(g.Text(), "SELECT ME") })
	for i := 0; i < 4; i++ {
		tt.Advance(16 * time.Millisecond)
		tt.Frame()
	}
	pane, ok := tt.Find("Reviewer's terminal")
	if !ok {
		t.Fatalf("no terminal on screen: %q", tt.Texts())
	}
	// The pane's padding (10, 8) and cells of 13 px type: row 2 sits about 8 + 1.5 lines down.
	adv, line := p2Metrics(13)
	cw, lh := adv*p2CellWidth(adv, 1), line*p2LineHeight(line, 1) // factors of the face's advance and line
	x0, y := pane.X+10+cw/2, pane.Y+8+lh*1.5
	x1 := pane.X + 10 + cw*26.5
	tt.Press(x0, y)
	for i := 1; i <= 6; i++ {
		tt.Move(x0+(x1-x0)*float32(i)/6, y)
		tt.Frame()
	}
	tt.Release(x1, y)
	tt.Frame()
	// The drag's end copies it (copy on select), and Cmd+C copies it again.
	if got := tt.Clipboard(); !strings.Contains(got, "SELECT ME FROM THE TERMINA") {
		t.Fatalf("the drag's end copied %q", got)
	}
	macTerminalKeys(t)
	tt.SetClipboard("")
	tt.Key(ui.Super, ui.KeyC)
	tt.Frame()
	if got := tt.Clipboard(); !strings.Contains(got, "SELECT ME FROM THE TERMINA") {
		t.Fatalf("a drag over the pane's second row and Cmd+C copied %q (pane %+v)", got, pane)
	}
	if typed := src.typedNow(); strings.Contains(typed, "\x1b[<") {
		t.Fatalf("the drag went to the pane as the mouse: %q", typed)
	}

	// The wheel still scrolls the pane as herdr asked: one SGR wheel report a row.
	tt.Scroll(x0, y, 0, -40)
	tt.Frame()
	want := "rr-reviewer:\x1b[<64;1;1M"
	deadline := time.Now().Add(3 * time.Second * testSlow)
	for !strings.Contains(src.typedNow(), want) {
		if time.Now().After(deadline) {
			t.Fatalf("the wheel up sent %q, want %q", src.typedNow(), want)
		}
		pump("the wheel", func() bool { return true })
		time.Sleep(10 * time.Millisecond)
	}
}
