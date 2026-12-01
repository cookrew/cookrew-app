package app

import "testing"

// TestP4BoxHint is GlobalPrompt.tsx's roomHint (dev 0.6.109): on a machine's own
// page the box aimed at the room's card says the room's hint; at any other card,
// or nobody, nothing; a desktop's own window never asks for a room.
func TestP4BoxHint(t *testing.T) {
	p := &p7PageFake{room: `{"owner":"drej","members":[{"username":"mira","role":"member"}],"workspace":"Ops","cardId":"scout-1","agent":{"name":"Scout"}}`}
	s, updates, _ := p7RoomRig(t, p)
	hint := func() string { s.p7RoomPass(); return s.p4BoxHint("scout-1", "Scout") }
	p7Pump(t, updates, "the room's hint", func() bool { return hint() != "" })
	if got := hint(); got != p7RoomCopy.Hint {
		t.Fatalf("hint %q, want %q", got, p7RoomCopy.Hint)
	}
	if s.p4BoxHint("other", "Other") != "" || s.p4BoxHint("", "") != "" {
		t.Fatal("a card not the room's, or nobody, got the room's hint")
	}
	d, _, _ := p7RoomRig(t, parityDeskSource{})
	d.p7RoomPass()
	if d.p4BoxHint("scout-1", "Scout") != "" || len(d.p7Room.entries) != 0 {
		t.Fatal("a desktop's own box asked for a room")
	}
}
