package app

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// p5IMECreateSource records the name a workspace is created with.
type p5IMECreateSource struct {
	p1CreateSource
	mu   *sync.Mutex
	name *string
}

func (f p5IMECreateSource) CreateWorkspace(_ context.Context, name, _, _ string) (json.RawMessage, error) {
	f.mu.Lock()
	*f.name = name
	f.mu.Unlock()
	return json.RawMessage(`{}`), nil
}

// TestP5IMEPreeditIsNotCommittedByAPress is D-P5-1 (FEATURE-GAPS D1): with
// Pinyin on, "QA " typed and "w s" still the input method's preedit (marked,
// underlined), a press on CREATE must not commit the preedit as text. Before
// the fix the field's focus going to the press ran MyGo's
// textInputAdapter.release → UnmarkText, which keeps marked text as typed, and
// the workspace was created as "QA w s". The path is the real one: Tester.Compose
// is the input method's setMarkedText on the field's TextInputClient, and the
// click moves the focus as a pointer does.
func TestP5IMEPreeditIsNotCommittedByAPress(t *testing.T) {
	s, settle := p5Store(t)
	s.stop = StopWorkspaces
	var mu sync.Mutex
	var created string
	s.src = p5IMECreateSource{p1CreateSource{s.src.(p2DeskSource)}, &mu, &created}
	settle()
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	if err := view.Click("New workspace"); err != nil {
		t.Fatal(err)
	}
	step := func() {
		for i := 0; i < 10; i++ {
			time.Sleep(10 * time.Millisecond * testSlow)
			settle()
			view.Frame()
		}
	}
	step()
	if s.creating == nil {
		t.Fatal("no create sheet")
	}
	view.Type("QA ")
	view.Frame()
	view.Compose("w s", 3) // Pinyin's preedit for "ws", its syllables spaced
	step()
	if got := s.creating.name; got != "QA " {
		t.Fatalf("the preedit went into the value while composing: %q", got)
	}
	view.Key(0, ui.KeyEnter)
	view.Frame()
	if s.creating == nil || s.creating.busy {
		t.Fatal("Enter submitted the workspace while the input method was composing")
	}
	if err := view.Click("Create"); err != nil {
		t.Fatal(err)
	}
	step()
	deadline := time.Now().Add(3 * time.Second * testSlow)
	for {
		mu.Lock()
		got := created
		mu.Unlock()
		if got != "" {
			if got != "QA" {
				t.Fatalf("created as %q: the input method's preedit was committed by the press", got)
			}
			break
		}
		if time.Now().After(deadline) {
			name := ""
			if s.creating != nil {
				name = s.creating.name
			}
			t.Fatalf("nothing was created (name in the field %q)", name)
		}
		step()
	}
}

// TestP5IMECommitStillTypes: what the input method commits (insertText) is
// typed, composing or not, and the field keeps it when the focus leaves.
func TestP5IMECommitStillTypes(t *testing.T) {
	value := ""
	other := ""
	view := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Children(func() {
			imeTextInputBase(c.Key("a"), &value).Label("A").Width(200).Height(30)
			imeTextInputBase(c.Key("b"), &other).Label("B").Width(200).Height(30)
		})
	}, 400, 200)
	view.Frame()
	if err := view.Click("A"); err != nil {
		t.Fatal(err)
	}
	view.Frame()
	view.Type("x ")
	view.Compose("ni hao", 6)
	view.Frame()
	view.Type("你好") // the candidate chosen: the input method's insertText
	view.Frame()
	if value != "x 你好" {
		t.Fatalf("after the commit: %q", value)
	}
	if err := view.Click("B"); err != nil {
		t.Fatal(err)
	}
	view.Frame()
	view.Frame()
	if value != "x 你好" {
		t.Fatalf("after the focus left: %q", value)
	}
	// Composing again, then pressing the other field: the preedit is given up.
	if err := view.Click("A"); err != nil {
		t.Fatal(err)
	}
	view.Frame()
	view.Compose("w s", 3)
	view.Frame()
	if err := view.Click("B"); err != nil {
		t.Fatal(err)
	}
	view.Frame()
	view.Frame()
	if value != "x 你好" {
		t.Fatalf("the preedit was kept when the focus left: %q", value)
	}
}
