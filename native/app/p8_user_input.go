package app

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// presenceEvery bounds the idle lock's presence ping (AccountSurface.tsx · ACTIVITY_EVERY_MS).
const presenceEvery = 30 * time.Second

// THE OWNER'S LAST TOUCH (user-input.ts · watchUserInput, lastUserInputAt): any press or key
// anywhere in the window. A terminal mounted within 5 s of one was opened by someone, so it
// claims the pane's size (pane-size.ts · openedAt) — the press that opened an agent in full
// counts, not only words typed into that terminal.
func (s *Store) noteUserInput(ev ui.InputEvent) {
	if ev.Kind == ui.InputPointerDown || ev.Kind == ui.InputKeyDown {
		s.userInputAt = time.Now()
	}
	if isPresence(ev.Kind) {
		s.pingPresence(time.Now())
	}
}

// isPresence is AccountSurface.tsx's presence events: a press, a key, typed text or a wheel.
func isPresence(kind ui.InputKind) bool {
	switch kind {
	case ui.InputPointerDown, ui.InputKeyDown, ui.InputText, ui.InputScroll:
		return true
	}
	return false
}

// pingPresence tells the idle lock a person is here (account:activity), at most every
// presenceEvery. Without it only a focus change counted, so a window kept in front and
// worked in locked fifteen minutes after it was brought there. Never while locked: the
// lock screen's own keys are not presence (lock.ts · activity).
func (s *Store) pingPresence(now time.Time) {
	if s.account.status.Locked || now.Sub(s.presenceAt) < presenceEvery {
		return
	}
	s.presenceAt = now
	s.accountCall("activity", nil, func([]byte, error) {})
}

// lastInputFor is when the owner last did anything that opens or drives the terminal id.
func (s *Store) lastInputFor(id string) time.Time {
	if t := s.lastInput[id]; t.After(s.userInputAt) {
		return t
	}
	return s.userInputAt
}
