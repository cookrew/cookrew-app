package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// gridSource is a pane that shows what it is given.
type gridSource struct {
	*accountSource
	first string
}

func (g gridSource) Attach(ctx context.Context, _ string, s source.PtyStream) {
	s.OnHello(source.Hello{Cols: 40, Rows: 10})
	s.OnData(g.first)
	<-ctx.Done()
}

// gridWorld is a grid on a pane that shows first, drawn 400 by 200; sent reads what it typed.
func gridWorld(t *testing.T, first, until string) (*grid, *ui.Tester, func(want string) string) {
	t.Helper()
	keys := make(chan termKeys, 256)
	ctx, cancel := context.WithCancel(context.Background())
	lt := openTermWith(ctx, gridSource{&accountSource{fx: loadFixture(t)}, first}, "t1", InkOf("ink", false), "ink", time.Time{}, keys, func() {},
		func(conn *termConn, th *TermThemeT, wake func()) (screen, error) { return newGrid(conn, th, wake), nil })
	t.Cleanup(func() { lt.Close(); cancel() })
	for end := time.Now().Add(3 * time.Second); !strings.Contains(lt.Scr.Text(), until); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("screen %q", lt.Scr.Text())
		}
	}
	tt := ui.NewTester(func(c *ui.Context) { lt.Scr.View(c, "term") }, 400, 200)
	tt.Frame()
	sent := func(want string) string {
		got := ""
		for end := time.After(2 * time.Second); !strings.Contains(got, want); {
			select {
			case k := <-keys:
				got += k.data
			case <-end:
				t.Fatalf("sent %q, want %q", got, want)
			}
		}
		return got
	}
	return lt.Scr.(*grid), tt, sent
}

func gridLines(from, to int) string {
	var b strings.Builder
	for i := from; i <= to; i++ {
		b.WriteString("line " + itoa(i))
		if i < to {
			b.WriteString("\r\n")
		}
	}
	return b.String()
}

// It takes text as a field does, so the app's own single keys are not heard over it: Enter opened the
// prompt box in the console, and the command was never run.
func TestGridTakesText(t *testing.T) {
	_, tt, sent := gridWorld(t, "$ ", "$")
	if err := tt.Click("term"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if _, on := tt.TextCaret(); !on {
		t.Fatal("no text caret: a phone shows no keyboard for it, and the app takes its Enter")
	}
	tt.Type("ls")
	tt.Key(0, ui.KeyEnter)
	if got := sent("\r"); got != "ls\r" {
		t.Fatalf("sent %q", got)
	}
}

// In a Mac's browser the toolkit hears ⌘ as Control and ⌃ as Command: ⌃C is the interrupt, ⌘C the copy.
func TestGridMacBrowserKeys(t *testing.T) {
	was := keysGOOS
	keysGOOS = "webmac"
	defer func() { keysGOOS = was }()
	g, tt, sent := gridWorld(t, "hello world", "world")
	_ = tt.Click("term")
	tt.Frame()
	tt.Key(ui.Ctrl, ui.KeyC)  // ⌘C with nothing selected
	tt.Key(ui.Super, ui.KeyC) // ⌃C there, not the ⌘ itself
	if got := sent("\x03"); got != "\x03" {
		t.Fatalf("sent %q: ⌘C must not interrupt", got)
	}
	g.selectAt(12, 10, 2)
	tt.Key(ui.Ctrl, ui.KeyC)
	if got := tt.Clipboard(); got != "hello" {
		t.Fatalf("⌘C copied %q", got)
	}
	tt.Key(ui.Ctrl, ui.KeyK)
	if got := sent("\x0c"); got != "\x0c" {
		t.Fatalf("⌘K sent %q", got)
	}
}

// A drag of a finger or a touchpad moves by less than a row at a time, and adds up.
func TestGridScrollsByParts(t *testing.T) {
	g, tt, _ := gridWorld(t, gridLines(1, 40), "line 40")
	for range 40 {
		tt.Scroll(100, 100, 0, -4)
		tt.Frame()
	}
	if want := int(160 / g.rh); g.scroll < want-1 || g.scroll > want+1 {
		t.Fatalf("scrolled %d rows for 160 of %v each", g.scroll, g.rh)
	}
	if tt.HasText("line 40") {
		t.Fatalf("still at the foot: %q", tt.Texts())
	}
	// Output that comes meanwhile leaves the reader where they were.
	before := tt.Texts()
	(*liveTerm)(g.conn).data("\r\n" + gridLines(41, 43))
	for end := time.Now().Add(2 * time.Second); g.HistoryRows() < 33 && time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
	}
	tt.Frame()
	if after := tt.Texts(); strings.Join(after, "|") != strings.Join(before, "|") {
		t.Fatalf("the rows moved under the reader:\n%q\n%q", before, after)
	}
}

func TestGridSelection(t *testing.T) {
	g, tt, _ := gridWorld(t, "cd /usr/local/bin\r\n"+strings.Repeat("x", 40)+"yz\r\n中文 ok", "ok")
	at := func(col, row int) (float32, float32) {
		return g.padL + (float32(col)+0.5)*g.cw, g.padY + (float32(row)+0.5)*g.rh
	}
	x, y := at(6, 0)
	g.selectAt(x, y, 2)
	if got := g.Selected(); got != "/usr/local/bin" {
		t.Fatalf("a word: %q", got)
	}
	// A line longer than the screen is one line; a drag back over it selects the same.
	x, y = at(1, 2)
	g.selectAt(x, y, 1)
	x, y = at(0, 1)
	g.selectTo(x, y)
	if got := g.Selected(); got != strings.Repeat("x", 40)+"yz" {
		t.Fatalf("over the edge: %q", got)
	}
	x, y = at(0, 3)
	g.selectAt(x, y, 3)
	if got := g.Selected(); got != "中文 ok" {
		t.Fatalf("wide characters: %q", got)
	}
	// A mouse's drag copies as it ends.
	x0, y0 := at(0, 0)
	x1, y1 := at(1, 0)
	tt.Press(x0, y0)
	tt.Move(x1, y1)
	tt.Release(x1, y1)
	tt.Frame()
	if got := tt.Clipboard(); got != "cd" {
		t.Fatalf("the drag copied %q", got)
	}
}

// Ctrl on the phone's row holds for the next letter; a key that acts on words being composed sends
// them first, once.
func TestGridPhoneKeys(t *testing.T) {
	g, _, sent := gridWorld(t, "$ ", "$")
	g.ArmCtrl(true)
	g.input(ui.InputEvent{Kind: ui.InputText, Text: "R"}, ui.Services{})
	g.input(ui.InputEvent{Kind: ui.InputText, Text: "x"}, ui.Services{})
	if got := sent("x"); got != "\x12x" || g.CtrlArmed() {
		t.Fatalf("sent %q, armed %v", got, g.CtrlArmed())
	}
	g.input(ui.InputEvent{Kind: ui.InputCompose, Text: "gi"}, ui.Services{})
	g.PressKey(0, ui.KeyTab)
	g.input(ui.InputEvent{Kind: ui.InputCompose, Text: "git"}, ui.Services{})
	g.input(ui.InputEvent{Kind: ui.InputCompose}, ui.Services{})
	g.input(ui.InputEvent{Kind: ui.InputText, Text: "git"}, ui.Services{})
	if got := sent("t"); got != "gi\tt" {
		t.Fatalf("sent %q", got)
	}
}

// A finger's tap takes the keyboard; a drag through the history does not.
func TestGridKeyboardOnTap(t *testing.T) {
	was := phoneOS
	phoneOS = true
	defer func() { phoneOS = was }()
	_, tt, _ := gridWorld(t, gridLines(1, 40), "line 40")
	tt.FingerDown(100, 60)
	tt.FingerMove(100, 120)
	tt.FingerUp(100, 120)
	for range 200 {
		tt.Advance(16 * time.Millisecond)
	}
	tt.Frame()
	if _, on := tt.TextCaret(); on {
		t.Fatal("a drag brought the keyboard up")
	}
	tt.FingerDown(100, 60)
	tt.FingerUp(100, 60)
	tt.Frame()
	tt.Frame()
	if _, on := tt.TextCaret(); !on {
		t.Fatal("a tap did not bring the keyboard")
	}
}
