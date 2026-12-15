package app

import (
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The Shelf (owner 12-10): pinned artifacts on top in the pinned panel's order,
// then the rest by their last change, newest first; unknown changes last, in place.
func TestShelfOrderedPinnedThenNewest(t *testing.T) {
	item := func(id string) chatShelfItem { return chatShelfItem{t: FleetAttachment{ID: id}} }
	items := []chatShelfItem{item("old"), item("p2"), item("none1"), item("new"), item("p1"), item("none2"), item("mid")}
	at := map[string]float64{"old": 100, "new": 300, "mid": 200, "p1": 50, "p2": 400}
	got := shelfOrdered(items, []string{"p1", "p2"}, func(id string) float64 { return at[id] })

	var ids []string
	for _, it := range got {
		ids = append(ids, it.t.ID)
		if it.pinned != (it.t.ID == "p1" || it.t.ID == "p2") {
			t.Errorf("%s pinned = %v", it.t.ID, it.pinned)
		}
	}
	want := []string{"p1", "p2", "new", "mid", "old", "none1", "none2"}
	if !slices.Equal(ids, want) {
		t.Fatalf("shelf order = %v, want %v", ids, want)
	}
	if items[1].pinned {
		t.Fatal("shelfOrdered changed its input")
	}
}

// Within one agent the newest wire comes first, so an artifact with no known change still
// reads newest first.
func TestChatShelfNewestWireFirst(t *testing.T) {
	a := FleetAgent{ID: "a", Attachments: []FleetAttachment{{ID: "first"}, {ID: "second"}}}
	ws := &FleetWorkspace{Loose: []FleetAttachment{{ID: "loose"}}}
	got := chatShelf(ws, chatStations{feed: []FleetAgent{a}})
	var ids []string
	for _, it := range got {
		ids = append(ids, it.t.ID)
	}
	if want := []string{"second", "first", "loose"}; !slices.Equal(ids, want) {
		t.Fatalf("shelf gather = %v, want %v", ids, want)
	}
}

// Drawn on the chat page: an artifact pinned in the workspace stands at the Shelf's top,
// marked with the pin, whatever its place in the agents' order.
func TestShelfDrawsPinnedOnTop(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.chatForce = true
	s.shell.chatTour = "done"
	settle(tt)
	ws := s.openWorkspace()
	gathered := chatShelf(ws, s.chatStations(ws))
	if len(gathered) < 2 {
		t.Fatalf("the fixture's shelf is too small: %d", len(gathered))
	}
	last := gathered[len(gathered)-1].t
	card := s.itemCard(last.ID)
	if card == nil {
		t.Fatalf("no card for %s", last.ID)
	}
	card.Pinned = true
	settle(tt)
	top, ok := tt.Find("Open artifact: " + last.Title)
	if !ok {
		t.Fatalf("pinned artifact not drawn: %q", tt.Texts())
	}
	for _, it := range gathered[:len(gathered)-1] {
		r, ok := tt.Find("Open artifact: " + it.t.Title)
		if ok && r.Y <= top.Y {
			t.Fatalf("%q (y %v) drawn above the pinned %q (y %v)", it.t.Title, r.Y, last.Title, top.Y)
		}
	}
	if dir := os.Getenv("CHAT_SHOT"); dir != "" {
		if f, err := os.Create(filepath.Join(dir, "shelf-pinned.png")); err == nil {
			png.Encode(f, tt.Image())
			f.Close()
		}
	}
}

// shelfRowFixture opens the chat page and returns an unpinned artifact of the Shelf.
func shelfRowFixture(t *testing.T, s *Store, tt *ui.Tester) (FleetAttachment, *Card) {
	t.Helper()
	s.chatForce, s.shell.chatTour = true, "done"
	settle(tt)
	ws := s.openWorkspace()
	for _, it := range chatShelf(ws, s.chatStations(ws)) {
		if card := s.itemCard(it.t.ID); card != nil && !card.Pinned {
			return it.t, card
		}
	}
	t.Fatal("the fixture's shelf has no unpinned artifact with a card")
	return FleetAttachment{}, nil
}

// Owner 12-15: the Shelf's pin sits at the row's right end, shown while a mouse hovers
// the row; pinned, it always shows and a press unpins.
func TestShelfPinRightOnHover(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	art, card := shelfRowFixture(t, s, tt)
	row, ok := tt.Find("Open artifact: " + art.Title)
	if !ok {
		t.Fatalf("artifact row not drawn: %q", tt.Texts())
	}
	pin, ok := tt.Find("Pin " + art.Title)
	if !ok {
		t.Fatal("no pin on the Shelf row")
	}
	if pin.X+pin.W < row.X+row.W-4 || pin.X < row.X+row.W/2 {
		t.Fatalf("pin %+v not at the right end of row %+v", pin, row)
	}
	tt.Move(row.X+10, row.Y+row.H/2)
	settle(tt)
	shelfShot(tt, "shelf-hover.png")
	if err := tt.Click("Pin " + art.Title); err != nil {
		t.Fatal(err)
	}
	if !card.Pinned {
		t.Fatal("pressing the pin did not pin the artifact")
	}
	settle(tt)
	if _, ok := tt.Find("Unpin " + art.Title); !ok {
		t.Fatal("a pinned artifact shows no Unpin")
	}
	if err := tt.Click("Unpin " + art.Title); err != nil {
		t.Fatal(err)
	}
	if card.Pinned {
		t.Fatal("pressing a pinned artifact's pin did not unpin it")
	}
}

// On a phone a finger swipes the row left to show its PIN; a press on that pins it.
func TestShelfSwipeLeftShowsPin(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	tt.SetPreferences(ui.Preferences{Pointer: ui.PointerCoarse, AnyPointer: ui.PointerCoarse, ReduceMotion: true, TextScale: 1})
	art, card := shelfRowFixture(t, s, tt)
	row, ok := tt.Find("Open artifact: " + art.Title)
	if !ok {
		t.Fatalf("artifact row not drawn: %q", tt.Texts())
	}
	x, y := row.X+row.W-20, row.Y+row.H/2
	// A finger swiping the row left, on the tester's clock (MyGo's own touch_test.go).
	tt.FingerDown(x, y)
	tt.Advance(time.Millisecond)
	for i := 1; i <= 5; i++ {
		tt.FingerMove(x-float32(i)*20, y)
		tt.Frame()
		tt.Advance(16 * time.Millisecond)
	}
	tt.FingerUp(x-100, y)
	tt.Advance(2 * time.Second)
	settle(tt)
	if off := s.shelfSwipe[art.ID]; off == nil || off.X != -shelfPinReveal {
		t.Fatalf("swiped row rests at %+v, want x %v", off, -shelfPinReveal)
	}
	pin, ok := tt.Find("Pin " + art.Title)
	if !ok {
		t.Fatal("no PIN under the swiped row")
	}
	shelfShot(tt, "shelf-swiped.png")
	tt.ClickAt(pin.X+pin.W/2, pin.Y+pin.H/2)
	settle(tt)
	if !card.Pinned {
		t.Fatal("pressing the swiped-out PIN did not pin the artifact")
	}
	if _, ok := tt.Find("Unpin " + art.Title); !ok {
		t.Fatal("a pinned artifact shows no Unpin on a phone")
	}
}

// shelfShot keeps the picture under CHAT_SHOT, for a look by eye.
func shelfShot(tt *ui.Tester, name string) {
	dir := os.Getenv("CHAT_SHOT")
	if dir == "" {
		return
	}
	if f, err := os.Create(filepath.Join(dir, name)); err == nil {
		png.Encode(f, tt.Image())
		f.Close()
	}
}
