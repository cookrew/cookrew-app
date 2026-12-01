package app

import "github.com/cookrew/cookrew-app/native/core/source"

// THE ROOM A MEMBER HAS OPEN IN THIS WINDOW (member-room-place.ts): another
// account's sandbox, entered from the devices stop; while one is open the
// window's own box steps aside, as it does inside a machine. P4 draws the
// view (MemberRoomView) and the dock's step-aside; this is the place itself.

// p7MemberPlaceOpen is memberRoomPlace.open.
func (s *Store) p7MemberPlaceOpen(room source.RoomRow) {
	s.p7MemberOpen = &room
}

// p7MemberPlaceClose is memberRoomPlace.close: nothing when none is open.
func (s *Store) p7MemberPlaceClose() {
	s.p7MemberOpen = nil
}

// p7MemberPlace is useMemberRoomOpen: the room open now, or nil.
func (s *Store) p7MemberPlace() *source.RoomRow {
	return s.p7MemberOpen
}
