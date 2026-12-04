package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Where a name renames (NameEdit.tsx: each place its own field). A card open
// over the crew draws its name twice; one state for both opened two fields,
// focused the crew's under the card, and the press into the card's closed both.

// nameSpots is every name at rest that renames on a double-click, in build order.
func nameSpots(r *cardsRig, name string) []ui.Rect {
	var out []ui.Rect
	for _, a := range r.tt.AccessAll() {
		if a.Name == name && a.Description == "Double-click to rename" {
			out = append(out, a.Bounds)
		}
	}
	return out
}

// nameFields is every open rename field of name.
func nameFields(r *cardsRig, name string) []ui.AccessInfo {
	var out []ui.AccessInfo
	for _, a := range r.tt.AccessAll() {
		if a.Name == "Rename "+name {
			out = append(out, a)
		}
	}
	return out
}

func nameCentre(b ui.Rect) (float32, float32) { return b.X + b.W/2, b.Y + b.H/2 }

func frames(r *cardsRig, n int) {
	for range n {
		r.tt.Frame()
	}
}

// The open card's name: one field, the card's, focused; a press into it keeps
// it; what is typed there is what is saved.
func TestNameEditOpenCardIsItsOwnField(t *testing.T) {
	r := newCardsRig(t)
	r.s.card = "rr-planner"
	r.tt.Frame()
	spots := nameSpots(r, "Planner")
	if len(spots) != 2 {
		t.Fatalf("want the crew's name and the card's, got %v", spots)
	}
	card := spots[1]
	x, y := nameCentre(card)
	r.tt.ClickAt(x, y)
	r.tt.ClickAt(x, y)
	frames(r, 2)
	fields := nameFields(r, "Planner")
	if len(fields) != 1 || !fields[0].Focused {
		t.Fatalf("want one focused field, got %+v", fields)
	}
	if f := fields[0].Bounds; f.Y > card.Y+card.H || f.Y+f.H < card.Y {
		t.Fatalf("the field %+v is not where the card's name %+v was", f, card)
	}
	// The press into the field in sight is a caret, not a close.
	fx, fy := nameCentre(fields[0].Bounds)
	r.tt.ClickAt(fx, fy)
	frames(r, 2)
	if !r.s.nameEditOf("rr-planner", nameAtCard).st.Editing {
		t.Fatal("a press into the field closed it")
	}
	if r.s.nameEditOf("rr-planner", nameAtCrew).st.Editing {
		t.Fatal("the crew's name opened too")
	}
	r.tt.Key(ui.Super, ui.KeyA)
	r.tt.Type("Planner Two")
	r.tt.Key(0, ui.KeyEnter)
	r.called("rename rr-planner Planner Two")
}

// ⋯ → Rename in the full view opens the head's field, and only it.
func TestNameEditFullMoreOpensTheHead(t *testing.T) {
	r := newCardsRig(t)
	r.s.openFull("rr-planner")
	r.tt.Frame()
	head := nameSpots(r, "Planner")
	if len(head) != 1 {
		t.Fatalf("want the head's name, got %v", head)
	}
	r.click("More")
	r.click("Rename")
	frames(r, 2)
	fields := nameFields(r, "Planner")
	if len(fields) != 1 || !fields[0].Focused {
		t.Fatalf("want one focused field, got %+v", fields)
	}
	// .cr-name-input: as wide as its words, and the words stay where they stood.
	f := fields[0].Bounds
	if f.W > head[0].W/2 {
		t.Fatalf("the field %v spans the head (%v): it should be as wide as “Planner”", f.W, head[0].W)
	}
	if d := f.X + 6 - head[0].X; d < -1 || d > 1 {
		t.Fatalf("the words moved %v px as the field opened (field %+v, name %+v)", d, f, head[0])
	}
	r.tt.Type("Lead")
	r.tt.Key(0, ui.KeyEnter)
	r.called("rename rr-planner Lead")
}

// A refusal said on a closed name takes no room: what is under the name stays put.
func TestNameEditRefusalTakesNoRoom(t *testing.T) {
	r := newCardsRig(t)
	r.s.openFull("rr-planner")
	r.tt.Frame()
	// The head's state word, under its name.
	under := func() ui.Rect {
		r.t.Helper()
		var at ui.Rect
		found := false
		for _, a := range r.tt.AccessAll() {
			if a.Name == "NEEDS YOU" && (!found || a.Bounds.Y < at.Y) {
				at, found = a.Bounds, true
			}
		}
		if !found {
			r.t.Fatalf("no state word under the head's name: %q", r.tt.Texts())
		}
		return at
	}
	before := under()
	r.s.startRename("rr-planner", nameAtFull, "Planner")
	frames(r, 2)
	r.tt.Key(ui.Super, ui.KeyA)
	r.tt.Key(0, ui.KeyBackspace)
	r.s.commitRename("rr-planner", nameAtFull, "Planner", "blur")
	frames(r, 2)
	if _, ok := r.tt.Access("alert: " + emptyNameError); !ok {
		t.Fatalf("no refusal said: %q", r.tt.Texts())
	}
	if after := under(); after.Y != before.Y {
		t.Fatalf("the refusal pushed what is under the name from %v to %v", before.Y, after.Y)
	}
}

// One click on the crew's name opens its card after the double-click window; a
// second click inside the system's window, on the card's name now there, renames.
func TestNameEditDoubleClickAfterThePress(t *testing.T) {
	defer func(was time.Duration) { osDoubleClick = was }(osDoubleClick)
	for _, tc := range []struct {
		window  time.Duration
		renames bool
	}{{10 * time.Second, true}, {0, false}} {
		osDoubleClick = tc.window
		r := newCardsRig(t)
		crew := nameSpots(r, "Planner")
		if len(crew) != 1 {
			t.Fatalf("want the crew's name, got %v", crew)
		}
		r.tt.ClickAt(nameCentre(crew[0]))
		r.pump("the press", func() bool { return r.s.card == "rr-planner" })
		r.tt.Frame()
		spots := nameSpots(r, "Planner")
		r.tt.ClickAt(nameCentre(spots[len(spots)-1]))
		frames(r, 2)
		got := r.s.nameEditOf("rr-planner", nameAtCard).st.Editing
		if got != tc.renames {
			t.Fatalf("window %v: the card's field open = %v, want %v", tc.window, got, tc.renames)
		}
		if r.s.card != "rr-planner" {
			t.Fatalf("window %v: the press was taken back (card %q)", tc.window, r.s.card)
		}
	}
}
