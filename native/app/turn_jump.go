package app

import (
	"slices"
	"time"

	"github.com/egoist/mygo/ui"
)

// A turn the board's search found, opened: the agent in full with that turn at
// the top of its transcript, ringed for a moment. The transcript reads itself
// on first sight, so the jump waits for it, and pages the index back when the
// turn is older than the rows it holds.

const (
	turnFlashFor  = 2400 * time.Millisecond
	turnJumpPages = 50 // index pages of 100 a jump may read back before it gives up
)

type turnJump struct {
	agent   string
	ordinal int
	pages   int
}

type turnJumps struct {
	pending      *turnJump
	flashAgent   string
	flashOrdinal int
	flashAt      time.Time
}

// openAgentAtTurn shows agent id in full, its transcript at ordinal.
func (s *Store) openAgentAtTurn(id string, ordinal int) {
	s.openFull(id)
	if s.look == LookLive {
		s.look = LookChat // the terminal has no turns to stand at
	}
	s.jumps.pending = &turnJump{agent: id, ordinal: ordinal}
}

// applyTurnJump moves a loaded transcript to the pending turn, once.
func (s *Store) applyTurnJump(m *chatModel) {
	j := s.jumps.pending
	if j == nil || j.agent != m.id || !m.loaded {
		return
	}
	if m.err != "" {
		s.jumps.pending = nil
		return
	}
	if len(m.index) > 0 && j.ordinal < m.index[0].Ordinal && !m.atOldest && j.pages < turnJumpPages {
		if !m.paging {
			j.pages++
			s.pageChatBack(m)
		}
		return
	}
	s.jumps.pending = nil
	if !slices.Contains(m.space(), j.ordinal) {
		return // rolled back or gone: the transcript stays at its foot
	}
	m.stuck, m.seek = false, &chatSeek{id: j.ordinal}
	s.fillChat(m, j.ordinal)
	s.jumps.flashAgent, s.jumps.flashOrdinal, s.jumps.flashAt = m.id, j.ordinal, time.Now()
	s.wakeAfter(turnFlashFor + 60*time.Millisecond)
}

// turnFlash rings the turn a jump landed on while its moment lasts.
func (s *Store) turnFlash(row ui.Element, k Ink, agent string, ordinal int) {
	f := s.jumps
	if f.flashAgent != agent || f.flashOrdinal != ordinal || time.Since(f.flashAt) > turnFlashFor {
		return
	}
	row.Radius(k.R(10)).InsetShadow(0, 0, 0, 2, k.Gold)
}
