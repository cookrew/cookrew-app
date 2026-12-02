package app

import "testing"

// Closing the sheet over a guest must come back: p7RoomSheetClose asks the
// guest's share bookkeeping to forget its visit, and that used to call
// p7RoomSheetClose right back (a stack overflow in the merged tree, 0.7.0).
func TestClosingTheGuestSheetComesBack(t *testing.T) {
	s, settle := p2Store(t)
	g := &p6Guest{id: "0b1d2c3e-4f50-4a61-8b72-9c83d4e5f601"}
	s.p6.guest = g
	s.p4Guest.sharing = g
	s.p7RoomUI.Open = true
	s.p7RoomUI.DeviceID = g.id
	s.update(s.p7RoomSheetClose)
	settle()
	if s.p4Guest.sharing != nil {
		t.Fatal("the visit's sheet is still remembered")
	}
	if s.p7RoomUI.Open || s.p7RoomUI.DeviceID != "" {
		t.Fatalf("the sheet is still up: %+v", s.p7RoomUI)
	}
}
