package app

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// THE OWNER'S LAST TOUCH (user-input.ts · watchUserInput, lastUserInputAt): any press or key
// anywhere in the window. A terminal mounted within 5 s of one was opened by someone, so it
// claims the pane's size (pane-size.ts · openedAt) — the press that opened an agent in full
// counts, not only words typed into that terminal.
func (s *Store) noteUserInput(ev ui.InputEvent) {
	if ev.Kind == ui.InputPointerDown || ev.Kind == ui.InputKeyDown {
		s.userInputAt = time.Now()
	}
}

// lastInputFor is when the owner last did anything that opens or drives the terminal id.
func (s *Store) lastInputFor(id string) time.Time {
	if t := s.lastInput[id]; t.After(s.userInputAt) {
		return t
	}
	return s.userInputAt
}
