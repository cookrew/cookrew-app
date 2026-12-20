package app

import "github.com/cookrew/cookrew-app/native/core/source"

// THE SHEET'S LIVE LINK, KEPT IN THIS WINDOW: a reopened sheet shows the invite link it
// minted (its token is never read back from the registry), until it expires or is revoked.

// p7RoomLinkOf is the link this window minted for the room, while it is live.
func (s *Store) p7RoomLinkOf(deviceID string) *source.RoomInvite {
	link := s.p7RoomLinks[deviceID]
	if link == nil {
		return nil
	}
	if _, live := p7TimeUntil(link.ExpiresAt, s.p7RoomNow()); !live {
		return nil
	}
	shown := *link
	return &shown
}

// p7RoomKeepLink keeps (or, with nil, forgets) the room's minted link.
func (s *Store) p7RoomKeepLink(deviceID string, link *source.RoomInvite) {
	next := make(map[string]*source.RoomInvite, len(s.p7RoomLinks)+1)
	for id, one := range s.p7RoomLinks {
		if id != deviceID {
			next[id] = one
		}
	}
	if link != nil {
		kept := *link
		next[deviceID] = &kept
	}
	s.p7RoomLinks = next
}
