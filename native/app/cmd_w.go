package app

// ⌘W CLOSES THE TOPMOST THING, NOT THE WINDOW (App.tsx · cmdWRef).
//
// The Electron shell took ⌘W before AppKit saw it and handed it to the
// renderer, which closes the frontmost thing and leaves the window alone: a
// browser's tab when it has more than one, else the artifact in full screen, else
// the artifact's card, else the agent's page. Only when nothing is open does it do
// nothing at all — quitting is ⌘Q's. This is the same order over this app's own state.
//
// It is the same order whichever machine the window shows (owner 12-25): inside another
// machine of the account, and inside a room's sandbox, what stands open THERE closes first.
// Before, ⌘W on an artifact in another machine left the whole machine, and in a room it
// closed whatever this Mac had open behind the room.

// CmdW runs ⌘W. It answers whether it closed something.
func (s *Store) CmdW() bool {
	// Inside another machine: what is open in it, then the machine itself
	// (MachineGuestView.tsx · remotePlace.leave).
	if g := s.p6.guest; g != nil {
		if g.st == nil || !g.st.closeTopmost() {
			s.leaveMachine()
		}
		return true
	}
	// Inside a room's sandbox, where its own app stands: what is open in it. The room itself
	// is left by its ‹ or Esc, never by ⌘W.
	if st := s.memberStore(); st != nil {
		return st.closeTopmost()
	}
	return s.closeTopmost()
}

// memberStore is the store of the room's own app while a member's room stands in this window
// (p6_room_app.go); nil with no room open, or one still drawn by the member's page.
func (s *Store) memberStore() *Store {
	a, row := s.p6.roomApp, s.p7MemberPlace()
	if a == nil || row == nil || a.deviceID != row.DeviceID {
		return nil
	}
	return a.st
}

// closeTopmost closes the topmost thing open in this store. It answers whether there was one.
func (s *Store) closeTopmost() bool {
	// An artifact in full screen: its active tab first, when it has more than one (a browser's
	// tabs stay theirs to close); else out of full screen, and the card the person opened goes
	// with it. The pane's own pinned card stays: it was not opened, it stands there.
	if s.browser.full {
		fullID := s.browser.id
		if fullID == "" {
			fullID = s.item
		}
		if card := s.itemCard(fullID); card != nil && card.Kind == "browser" {
			if tabs := browserTabs(*card); len(tabs) > 1 {
				s.patchBrowser(card.ID, closeTabPatch(*card, activeBrowserTab(*card).ID))
				return true
			}
		}
		s.browser.full = false
		if s.item == fullID {
			s.closeItem()
		}
		return true
	}
	// The artifact's card the person opened: it stands over the agent's page, or beside it.
	if s.item != "" {
		s.closeItem()
		return true
	}
	// The agent's page.
	if s.full != "" {
		s.full = ""
		return true
	}
	// The shelf's card: closed, never stopped (the ✕ on it does as much).
	if s.card != "" {
		s.card = ""
		return true
	}
	// The board, when it is the frontmost surface.
	if s.board != nil {
		s.closeBoard()
		return true
	}
	// Nothing of this app's is open: the window stays, as the renderer left it.
	return false
}

// stepBack closes the topmost thing open in this store as a step back does (the title line's
// ‹ inside another machine or a room): the artifact's card the person opened, which stands
// over the agent or beside it, then the agent in full, then the shelf's card. False with
// nothing open.
func (s *Store) stepBack() bool {
	switch {
	case s.item != "":
		s.openItem("")
	case s.full != "":
		s.openFull("")
	case s.card != "":
		s.card, s.focus = "", ""
	default:
		return false
	}
	return true
}
