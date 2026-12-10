package app

import (
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"testing"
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
