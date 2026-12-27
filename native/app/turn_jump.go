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
	turnJumpPages = 50               // index pages of 100 a jump may read back before it gives up
	turnJumpWait  = 20 * time.Second // how long it waits for one of them
)

type turnJump struct {
	agent   string
	ordinal int
	pages   int       // index pages asked for
	oldest  int       // the oldest turn held when it last looked: a page that came moves it
	waited  time.Time // since when no page has come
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
	if len(m.index) > 0 && j.ordinal < m.index[0].Ordinal && !m.atOldest && j.pages < turnJumpPages && j.waits(m.index[0].Ordinal) {
		// A page is counted when it is asked for. After a read that failed the index rests
		// (chat_rest.go), and a build during the rest asks for nothing: counted, some fifty
		// builds gave the jump up after one read that failed.
		if !m.paging {
			if s.pageChatBack(m); m.paging {
				j.pages++
			}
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

// waits says the jump still waits for an older page: one came since it last looked, or it has
// waited less than turnJumpWait for the next. Over a line that answers nothing the jump ends
// there, the transcript left at its foot: it is not moved under its reader minutes later.
func (j *turnJump) waits(oldest int) bool {
	now := time.Now()
	if j.waited.IsZero() || oldest != j.oldest {
		j.oldest, j.waited = oldest, now
	}
	return now.Sub(j.waited) < turnJumpWait
}

// turnFlash rings the turn a jump landed on while its moment lasts.
func (s *Store) turnFlash(row ui.Element, k Ink, agent string, ordinal int) {
	f := s.jumps
	if f.flashAgent != agent || f.flashOrdinal != ordinal || time.Since(f.flashAt) > turnFlashFor {
		return
	}
	row.Radius(k.R(10)).InsetShadow(0, 0, 0, 2, k.Gold)
}
