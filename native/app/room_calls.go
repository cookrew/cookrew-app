package app

import "github.com/cookrew/cookrew-app/native/core/source"

// roomChat is the room calls: the source's own (the desktop's main), else the phone's (Store.Rooms).
func (s *Store) roomChat() (source.RoomChat, bool) {
	if c, ok := s.src.(source.RoomChat); ok {
		return c, true
	}
	if s.Rooms != nil {
		return s.Rooms, true
	}
	return nil, false
}

// roomInvites is the invite links: the source's own, else the phone's.
func (s *Store) roomInvites() (source.RoomInvites, bool) {
	if c, ok := s.src.(source.RoomInvites); ok {
		return c, true
	}
	if s.Rooms != nil {
		return s.Rooms, true
	}
	return nil, false
}

// roomRows is every room this account is in: the source's own, else the phone's.
func (s *Store) roomRows() (source.RoomRows, bool) {
	if c, ok := s.src.(source.RoomRows); ok {
		return c, true
	}
	if s.Rooms != nil {
		return s.Rooms, true
	}
	return nil, false
}
