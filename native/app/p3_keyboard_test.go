package app

import (
	"sync"
	"testing"

	"github.com/egoist/mygo/ui"
)

// p3RecLine keeps what a view sends its page.
type p3RecLine struct {
	mu  sync.Mutex
	got []map[string]any
}

func (l *p3RecLine) Send(m map[string]any) { l.mu.Lock(); l.got = append(l.got, m); l.mu.Unlock() }
func (l *p3RecLine) Close()                {}
func (l *p3RecLine) take() []map[string]any {
	l.mu.Lock()
	defer l.mu.Unlock()
	var g []map[string]any
	for _, m := range l.got {
		if m["t"] != "viewport-offer" && m["t"] != "watch-fields" { // the cast's own size and field watch, not input
			g = append(g, m)
		}
	}
	l.got = nil
	return g
}

// On a touch screen the page's frame carries ⌨: it opens the hidden field
// and RemoteKeyBar, what is typed goes to the page as keys (a word as text,
// Backspace as a key), the bar echoes it, Paste sends this device's
// clipboard as a paste, and ⌄ hides it all. With a mouse there is no ⌨.
func TestP3PhoneKeyboardFlow(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	line := &p3RecLine{}
	v := p3BarCast(t, 1180, 700, true)
	v.device, v.line, v.hasRev, v.revision, v.frameRev, v.id = nil, line, true, 3, 3, "rr-browser"
	s.cast = v
	view := func(c *ui.Context) {
		RegisterFonts()
		k := InkOf("ink", false)
		ui.Box(c).Size(1180, 760).Children(func() {
			v.viewWith(c, k, "the page", 1180, 700, nil)
			s.useLayers(c, k, 1180, 760)
		})
	}
	tt := ui.NewTester(view, 1180, 760)
	tt.Frame()
	if _, ok := tt.Find("Show keyboard"); ok {
		t.Fatal("a mouse got the phone's keyboard button")
	}
	tt.SetPreferences(ui.Preferences{Pointer: ui.PointerCoarse})
	tt.Frame()
	tt.Frame()
	tt.Click("Show keyboard")
	tt.Frame()
	tt.Frame()
	if !v.kbd.open || !tt.HasText("Typing into the page") {
		t.Fatalf("keyboard not up: open %v, %q", v.kbd.open, tt.Texts())
	}
	if active, _ := tt.TextInputActive(); !active {
		t.Fatal("the hidden field did not take the focus (the device's keyboard would not rise)")
	}
	tt.Type("h")
	tt.Frame()
	tt.Frame()
	got := line.take()
	if len(got) != 1 || got[0]["t"] != "key" || got[0]["key"] != "h" || got[0]["text"] != "h" || got[0]["revision"] != 3 {
		t.Fatalf("one letter: %v", got)
	}
	if !tt.HasText("h") {
		t.Fatalf("the bar does not echo it: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyBackspace)
	tt.Frame()
	tt.Frame()
	if got = line.take(); len(got) != 1 || got[0]["key"] != "Backspace" {
		t.Fatalf("backspace: %v", got)
	}
	tt.SetClipboard("from the phone")
	tt.Click("Paste from this phone into the page")
	tt.Frame()
	if got = line.take(); len(got) != 1 || got[0]["t"] != "paste" || got[0]["text"] != "from the phone" {
		t.Fatalf("paste: %v", got)
	}
	tt.Click("Select all in the page’s field")
	tt.Frame()
	if got = line.take(); len(got) != 1 || got[0]["key"] != "a" || got[0]["mods"] != p3Ctrl || got[0]["text"] != nil {
		t.Fatalf("select all: %v", got)
	}
	tt.Click("Hide the keyboard")
	tt.Frame()
	tt.Frame()
	if v.kbd.open || tt.HasText("Typing into the page") {
		t.Fatal("the bar stayed")
	}
	if _, ok := tt.Find("Show keyboard"); !ok {
		t.Fatalf("⌨ gone: %q", tt.Texts())
	}
}

// A phone's system reports no pointer kind (its preferences read as a mouse's):
// the page's frame still carries ⌨ there, asks for the page's fields, and the
// keyboard it opens stands over the page in full screen.
func TestP3PhoneBuildGetsTheKeyboardWithoutACoarsePointer(t *testing.T) {
	was := phoneOS
	phoneOS = true
	t.Cleanup(func() { phoneOS = was })
	s := p3Store(t, StopWorkspaces)
	line := &p3RecLine{}
	v := p3BarCast(t, 1180, 700, true)
	v.device, v.line, v.hasRev, v.revision, v.frameRev, v.id = nil, line, true, 3, 3, "rr-browser"
	s.cast = v
	view := func(c *ui.Context) {
		RegisterFonts()
		k := InkOf("ink", false)
		ui.Box(c).Size(1180, 760).Children(func() {
			v.viewWith(c, k, "the page", 1180, 700, nil)
			s.useLayers(c, k, 1180, 760)
		})
	}
	tt := ui.NewTester(view, 1180, 760)
	tt.Frame()
	tt.Frame()
	if _, ok := tt.Find("Show keyboard"); !ok {
		t.Fatalf("a phone build has no keyboard button: %q", tt.Texts())
	}
	line.mu.Lock()
	asked := false
	for _, m := range line.got {
		asked = asked || m["t"] == "watch-fields"
	}
	line.mu.Unlock()
	if !asked {
		t.Fatal("the page's fields were not asked for")
	}
	v.take(p3FieldsMsg(3, false, [4]float64{100, 100, 200, 40}), nil, 0, 0)
	v.tappedPage(150, 120, nowMs())
	tt.Frame()
	tt.Frame()
	if !v.kbd.open || !tt.HasText("Typing into the page") {
		t.Fatalf("a tap on a field did not raise the keyboard: open %v, %q", v.kbd.open, tt.Texts())
	}
	if active, _ := tt.TextInputActive(); !active {
		t.Fatal("the hidden field did not take the focus")
	}
}

// The keyboard changes the view's height, so the page is offered a new size and
// is between two sizes for a moment. The keyboard stays up through it (taking
// its field away dropped it, which changed the height again: it rose and fell
// without end, 2026-12-22), what is typed meanwhile goes once the page is
// there, and a page an agent holds still lets it go.
func TestP3KeyboardStaysWhileThePageChangesSize(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	line := &p3RecLine{}
	v := p3BarCast(t, 1180, 700, true)
	v.device, v.line, v.hasRev, v.revision, v.frameRev, v.id = nil, line, true, 3, 3, "rr-browser"
	s.cast = v
	view := func(c *ui.Context) {
		RegisterFonts()
		k := InkOf("ink", false)
		ui.Box(c).Size(1180, 760).Children(func() {
			v.viewWith(c, k, "the page", 1180, 700, nil)
			s.useLayers(c, k, 1180, 760)
		})
	}
	tt := ui.NewTester(view, 1180, 760)
	tt.SetPreferences(ui.Preferences{Pointer: ui.PointerCoarse})
	tt.Frame()
	tt.Frame()
	tt.Click("Show keyboard")
	tt.Frame()
	tt.Frame()
	line.take()
	// The page takes its new size: the viewport is a revision ahead of the picture.
	v.revision, v.moving = 4, true
	tt.Frame()
	tt.Frame()
	if !v.kbd.open || !tt.HasText("Typing into the page") {
		t.Fatalf("the keyboard fell while the page changed size: open %v, %q", v.kbd.open, tt.Texts())
	}
	if active, _ := tt.TextInputActive(); !active {
		t.Fatal("the hidden field lost the focus while the page changed size")
	}
	tt.Type("a")
	tt.Frame()
	tt.Frame()
	if got := line.take(); len(got) != 0 {
		t.Fatalf("a key went to a page between two sizes: %v", got)
	}
	v.moving, v.frameRev = false, 4
	tt.Frame()
	tt.Frame()
	if got := line.take(); len(got) != 1 || got[0]["key"] != "a" || got[0]["revision"] != 4 {
		t.Fatalf("what was typed meanwhile did not go once the page was there: %v", got)
	}
	v.agentHeld = true
	tt.Frame()
	tt.Frame()
	if tt.HasText("Typing into the page") {
		t.Fatal("the keyboard stayed over a page an agent holds")
	}
}

// onEveryKeyboard is onEveryScreen with the phone's keyboard up over the card.
func onEveryKeyboard(t *testing.T, use string, check func(t *testing.T, w *screenWorld, tt *ui.Tester)) {
	onEveryScreen(t, use, func(t *testing.T, w *screenWorld) {
		w.store.cast = w.v
		tt := ui.NewTester(func(c *ui.Context) {
			k := InkOf(w.store.Skin, false)
			ui.Box(c).Size(390, 480).Children(func() {
				w.v.view(c, k, "page", 390, 480)
				w.store.p3KeyLayer(c, k, 390, 480)
			})
		}, 390, 480)
		tt.SetPreferences(ui.Preferences{TextScale: 1, Pointer: ui.PointerCoarse, AnyPointer: ui.PointerCoarse})
		tt.Frame()
		if err := tt.Click("Show keyboard"); err != nil {
			t.Fatal(err)
		}
		tt.Frame()
		tt.Frame()
		check(t, w, tt)
	})
}

// keys are the keys and text the machine was sent since the last look.
func (w *screenWorld) keys() (out []map[string]any) {
	w.mac.mu.Lock()
	defer w.mac.mu.Unlock()
	for _, m := range w.mac.sent {
		if m["t"] == "key" || m["t"] == "text" {
			out = append(out, m)
		}
	}
	w.mac.sent = nil
	return out
}

// The field the phone's keyboard types into is always whole: a held Backspace goes on past the
// field's own length, what is typed after it is that letter alone, and a press on the bar leaves the
// keyboard up.
func TestTheHiddenFieldNeverRunsOut(t *testing.T) {
	onEveryKeyboard(t, "", func(t *testing.T, w *screenWorld, tt *ui.Tester) {
		w.keys()
		for range len(p3KbdPad) + 6 {
			tt.Key(0, ui.KeyBackspace)
			tt.Frame()
			tt.Frame()
			if got := w.keys(); len(got) != 1 || got[0]["key"] != "Backspace" {
				t.Fatalf("a Backspace sent %v", got)
			}
		}
		if err := tt.Click("Select all in the page’s field"); err != nil {
			t.Fatal(err)
		}
		tt.Frame()
		if active, _ := tt.TextInputActive(); !active {
			t.Fatal("a press on the bar took the phone's keyboard away")
		}
		w.keys()
		tt.Type("b")
		tt.Frame()
		tt.Frame()
		if got := w.keys(); len(got) != 1 || got[0]["key"] != "b" {
			t.Fatalf("b after them sent %v", got)
		}
	})
}
