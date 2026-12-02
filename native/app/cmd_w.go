package app

// ⌘W CLOSES THE TOPMOST THING, NOT THE WINDOW (App.tsx · cmdWRef).
//
// The Electron shell took ⌘W before AppKit saw it and handed it to the
// renderer, which closes the frontmost thing and leaves the window alone: a
// browser's tab when it has more than one, else the card over the whole window,
// else the card. Only when nothing is open does it do nothing at all — quitting
// is ⌘Q's. This is the same order over this app's own state.

// CmdW runs ⌘W. It answers whether it closed something.
func (s *Store) CmdW() bool {
	// Inside another machine the topmost thing is that machine: ⌘W leaves it
	// (MachineGuestView.tsx · remotePlace.leave). The visit, not the nested
	// store's guestIn, is what this store knows.
	if s.p6.guest != nil {
		s.leaveMachine()
		return true
	}
	// A card's page over the whole window: its active tab first, when it has
	// more than one (Browsers' tabs stay theirs to close).
	// The card in full screen is s.browser.id wherever it is shown: the item sheet
	// (s.item) or the panel under an agent's transcript, where s.item is "" and the
	// page over the window was skipped, so ⌘W closed the agent's page under it.
	fullID := s.browser.id
	if fullID == "" {
		fullID = s.item
	}
	if s.browser.full && fullID != "" {
		if card := s.itemCard(fullID); card != nil {
			if card.Kind == "browser" {
				if tabs := browserTabs(*card); len(tabs) > 1 {
					s.patchBrowser(card.ID, closeTabPatch(*card, activeBrowserTab(*card).ID))
					return true
				}
			}
			// One tab, or a note: out of full screen; from the sheet, the card goes too,
			// back to the canvas. An agent's page stays (its panel showed the card).
			s.browser.full = false
			if s.item == card.ID {
				s.item = ""
			}
			return true
		}
	}
	// The agent's page over the whole window.
	if s.full != "" {
		s.full = ""
		return true
	}
	// A card, artifact or browser, opened from the board.
	if s.item != "" {
		s.item = ""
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
