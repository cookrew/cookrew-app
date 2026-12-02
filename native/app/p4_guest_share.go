package app

// P4 · zoom/MachineGuestView.tsx on dev 0.6.109 (Room UX v5): the owner presses
// SHARE on the machine's room card inside the guest (room-chat/CardRoomTools.tsx);
// the guest cannot open the sheet (it does not hold the account), so it
// reports {kind: 'share'} over its bridge and the window, which does, opens
// RoomShareSheet over the guest for that machine. Natively the guest is a Store
// in this window (p6_machine_guest.go): its bridge is p4Guest.report.

// p4WireGuest gives a guest's Store its bridge's share report: the window marks
// this visit sharing (parseGuestReport · share), once it is still the visit.
func (s *Store) p4WireGuest(g *p6Guest, st *Store) {
	st.p4Guest.report = func() {
		s.update(func() {
			if s.p6.guest == g {
				// The window holds the account: its share sheet opens for that machine, over the guest
				// (MachineGuestView.tsx · RoomShareSheet).
				s.p4Guest.sharing = g
				s.p7RoomSheetOpen(g.id)
			}
		})
	}
}

// p4ShareToWindow is CardRoomTools.tsx · shareTarget's 'window': this page is
// a guest whose window can open the share sheet.
func (s *Store) p4ShareToWindow() bool { return s.p4Guest.report != nil }

// p4ReportShare is guestBridge().report({kind: 'share'}).
func (s *Store) p4ReportShare() {
	if s.p4Guest.report != nil {
		s.p4Guest.report()
	}
}

// p4GuestSharing is the machine whose room's sheet is up over the guest: its
// id, or "" (none asked, or the visit it was asked in is over).
func (s *Store) p4GuestSharing() string {
	g := s.p4Guest.sharing
	if g == nil || s.p6.guest != g {
		s.p4Guest.sharing = nil
		return ""
	}
	return g.id
}

// p4GuestShareDone closes the sheet (RoomShareSheet's onClose).
func (s *Store) p4GuestShareDone() {
	s.p4Guest.sharing = nil
	s.p7RoomSheetClose()
}

// p4GuestSheetOwner is the guest whose sheet the window's modal is, for the
// sheet to name its machine: "" when the sheet was opened from a device's card.
func (s *Store) p4GuestSheetOwner() string {
	if g := s.p4Guest.sharing; g != nil && s.p6.guest == g && s.p7RoomUI.Open && s.p7RoomUI.DeviceID == g.id {
		return g.id
	}
	return ""
}
