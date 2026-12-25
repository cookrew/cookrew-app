package app

import "github.com/egoist/mygo/ui"

// p1FoldedKeys is GlobalPrompt.tsx's two window listeners while the box is
// folded (enter-opens.ts), P1: Enter opens the box, and a picture pasted
// opens it with the picture attached. Both only while nothing that takes keys
// has them — TS's TAKES_KEYS: a field that takes text (FocusTakesText), and a
// focused button or link, which MyGo gives Enter before any shortcut — and
// never behind a dialog (MyGo's shortcuts are not heard there, as TS checks
// aria-modal). The face's own tip says "click, or press ⏎".
func (s *Store) p1FoldedKeys(c *ui.Context) {
	// An agent in full in the Active column is no sheet over the stop: its box is the dock's (full_active.go).
	clear := s.p1NothingOver() || s.card == "" && s.inActive() && s.p1ClearUnder()
	if s.promptShown() || c.FocusTakesText() || !clear {
		return
	}
	if s.shellAlone() && s.term != nil {
		// A shell has no box to open (shell_card.go): Enter goes back to its terminal.
		if c.Shortcut(0, ui.KeyEnter) {
			s.term.wantKeys = true
		}
		return
	}
	if c.Shortcut(0, ui.KeyEnter) && !c.ShortcutRepeated() {
		s.openPrompt()
		return
	}
	// ⌘V on a Mac, Ctrl+V on Windows (w3_keys.go): only here, where no field or terminal has the keys.
	if mods, key, ok := ShortcutPastePicture.keys(keysGOOS); ok && c.Shortcut(mods, key) {
		// The picture goes where the box's words go: the draft of whoever it is to.
		to, _ := s.promptTo()
		if s.takeClipboardPictures(c.Services(), to) {
			s.openPrompt()
		}
	}
}

// p1NothingOver: no sheet, panel, wall or card stands over the stop — where TS
// would find aria-modal, or a takes-keys element under the key. The list the
// window's "/" asks (view.go), with what "/" can ignore and Enter cannot: the
// ⋯ menu, the account sheet, the room's sheet, the close confirmation, the
// Activity panel and a hint card (each has an Enter, or a field, of its own).
func (s *Store) p1NothingOver() bool {
	return s.card == "" && s.p1NothingElseOver()
}

// p1NothingElseOver is p1NothingOver but for an agent's card: the crew's keys walk from one card to the next (agent_keys.go).
func (s *Store) p1NothingElseOver() bool { return s.full == "" && s.p1Clear() }

// p1Clear is p1NothingElseOver but for an agent in full.
func (s *Store) p1Clear() bool { return !s.itemAlone() && s.p1ClearUnder() }

// p1ClearUnder is p1Clear but for an artifact in full: nothing stands over the view.
func (s *Store) p1ClearUnder() bool {
	return s.board == nil && s.inspector == nil && s.wall == nil && s.renaming == nil &&
		s.creating == nil && s.directories == nil && !s.teams.open() && !s.skinSheet && !s.m13.open() && !s.firstShowing() &&
		(s.routing == nil || !s.routing.open) && !s.moreOpen && s.account.sheet == nil && !s.p7RoomUI.Open &&
		s.closing == "" && s.metrics == nil && (s.hints == nil || s.hints.shown == "")
}
