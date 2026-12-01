package app

// P4's hooks into P7's room layer (dev 0.6.109, Room UX v5): the views that
// carry a shared card's room. The room itself — what it is, its lines, its
// store — is P7's (p7_room_store.go, p7_room_words.go).

// p4BoxRoom is GlobalPrompt.tsx's toRoom: the room whose card the box speaks
// to, or nil (no card, or any card not a room's: always on a desktop's own).
func (s *Store) p4BoxRoom(to, name string) *p7CardRoom {
	if to == "" {
		return nil
	}
	return s.p7CardRoom(to, name)
}

// p4BoxHint is the placeholder the room puts in the box (GlobalPrompt.tsx ·
// roomHint): why words cannot be said just now, or the room's hint; "" when
// the box's card is no room's.
func (s *Store) p4BoxHint(to, name string) string {
	room := s.p4BoxRoom(to, name)
	if room == nil {
		return ""
	}
	if room.Error != "" {
		return p7ChatErrorSentence(room.Error, room.Room.Owner)
	}
	return p7RoomCopy.Hint
}
