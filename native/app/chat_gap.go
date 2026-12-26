package app

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// A GAP IN THE FOLLOWING LOSES NO TURN. The line that follows a conversation tells its newest turn
// only. While it was down, or between two of the machine's looks at the record (1 s), turns can
// have begun and ended: the next frame names a turn further on, and what lies between was shown
// only after leaving and opening again. So each frame is held against what is held here:
//
//   - turns missing before it, or the last one never seen to end: those turns are read;
//   - more of them than a page, a record that got shorter (/rewind), another turn in the place of
//     one held: the newest page is opened again.
//
// It reads the state, not the event: a read that failed is made again, after a rest (chat_rest.go).

// takeLive is a frame of the follower.
func (s *Store) takeLive(ctx context.Context, m *chatModel, t streamTail) {
	back := m.rewound(t)
	if n := len(m.blocks); n > 0 && t.Block != nil && !m.ahead {
		if last := m.blocks[n-1]; t.Block.Ordinal > last.Ordinal && !m.final && m.unsure == 0 {
			m.unsure = last.Ordinal
		}
	}
	m.takeTail(t)
	if t.Total > 0 {
		m.told = t.Total
	}
	if t.Block != nil {
		m.live = t.Block.ID
		m.err = ""
	}
	if back {
		m.dropAfter(t)
	}
	m.stale = m.stale || back || m.unopened // or the line is back after an opening that failed
	s.mend(ctx, m)
}

// mend reads what a frame showed to be missing: the newest page again, or the turns before it.
func (s *Store) mend(ctx context.Context, m *chatModel) {
	switch {
	case m.catching || m.mendRest.resting():
	case m.stale:
		s.readAgain(ctx, m)
	default:
		s.catchUp(ctx, m)
	}
}

// rewound is whether a frame says the record is not the one held any more. A record taken back
// (/rewind) keeps the places of the turns it lost (stream-materialise.ts), so its total stands and
// its newest turn is one from before; a card with no session file has a total that shrinks.
func (m *chatModel) rewound(t streamTail) bool {
	if t.Block == nil || m.ahead {
		return false
	}
	if t.Total > 0 && t.Total < m.told {
		return true
	}
	if n := len(m.blocks); n > 0 && m.blocks[n-1].Ordinal > t.Block.Ordinal {
		return true
	}
	held := m.loadedAt(t.Block.Ordinal)
	return held != nil && held.ID != t.Block.ID
}

// dropAfter lets go of what a shorter record has not got: the turns past its newest, and whatever
// else stood in the newest one's place.
func (m *chatModel) dropAfter(t streamTail) {
	last := t.Block.Ordinal
	m.blocks = pruneToTotal(m.blocks, last)
	kept := make([]StreamCheckpoint, 0, len(m.index))
	for _, r := range m.index {
		if r.Ordinal < last || r.Identity == t.Block.ID {
			kept = append(kept, r)
		}
	}
	m.index = kept
	m.unsure, m.gaveUp = 0, 0
}

// rowsBefore is the rows held that a fresh opening leaves standing: the older ones, when its page
// reaches them, and those it names. In its range the opening is the record.
func (m *chatModel) rowsBefore(fresh []StreamCheckpoint) []StreamCheckpoint {
	if len(fresh) == 0 {
		return m.index
	}
	first := fresh[0]
	named := map[string]bool{}
	for _, r := range fresh {
		named[r.Identity] = true
	}
	reaches := slices.ContainsFunc(m.index, func(r StreamCheckpoint) bool {
		return r.Identity == first.Identity || r.Ordinal == first.Ordinal-1
	})
	kept := make([]StreamCheckpoint, 0, len(m.index))
	for _, r := range m.index {
		if (reaches && r.Ordinal < first.Ordinal) || named[r.Identity] || r.Identity == m.live {
			kept = append(kept, r)
		}
	}
	return kept
}

// dropUnnamed lets go of the turns held that the rail names otherwise in their place, and of
// those under its oldest row, which nothing joins to it.
func (m *chatModel) dropUnnamed() {
	if len(m.index) == 0 {
		return
	}
	named, places := map[string]bool{}, map[int]bool{}
	for _, r := range m.index {
		named[r.Identity], places[r.Ordinal] = true, true
	}
	kept := make([]TraceBlock, 0, len(m.blocks))
	for _, b := range m.blocks {
		if named[b.ID] || (!places[b.Ordinal] && b.Ordinal > m.index[0].Ordinal) {
			kept = append(kept, b)
		}
	}
	m.blocks = kept
}

// missing is the turns to be read, from 0 for none: the turn followed until another came, or the
// hole nearest the newest turn, together when they touch.
func (m *chatModel) missing() (from, to int) {
	ids := m.space()
	for i := len(ids) - 1; i > 0; i-- {
		if ids[i-1] != ids[i]-1 {
			from, to = ids[i-1]+1, ids[i]-1
			break
		}
	}
	if from == m.gaveUp {
		from, to = 0, 0
	}
	switch {
	case m.unsure == 0:
	case from == m.unsure+1:
		from = m.unsure
	default:
		from, to = m.unsure, m.unsure
	}
	return from, to
}

// catchUp reads what is missing before the newest turn, one read at a time.
func (s *Store) catchUp(ctx context.Context, m *chatModel) {
	from, to := m.missing()
	if from == 0 || !m.loaded {
		return
	}
	after := m.nameOf(from - 1)
	if to-from >= traceWindow || (after == "" && from > 1) {
		s.readAgain(ctx, m)
		return
	}
	m.catching = true
	src, id := s.src, m.id
	go func() {
		raw, err := src.StreamBlocks(ctx, id, source.Cursor{After: after, Limit: to - from + 1, Light: true})
		var page blockPage
		if err == nil {
			err = json.Unmarshal(raw, &page)
		}
		s.update(func() {
			m.catching = false
			if ctx.Err() != nil {
				return
			}
			if err != nil {
				s.mendLater(ctx, m)
				return
			}
			m.mendRest.answered()
			m.unsure = 0
			if page.UnknownAfter {
				s.readAgain(ctx, m)
				return
			}
			m.takePage(page)
			if left, _ := m.missing(); left == from || left == from+1 {
				m.gaveUp = left // the machine has not got it either
			}
			s.mend(ctx, m) // another gap opened meanwhile
		})
	}()
}

// readAgain opens the newest page again, over what is held. What it leaves missing is not asked for again.
func (s *Store) readAgain(ctx context.Context, m *chatModel) {
	m.catching, m.stale = true, true
	src, id := s.src, m.id
	go func() {
		open, err := openChatStream(ctx, src, id, "")
		if err == nil && ctx.Err() == nil {
			s.readChatWindow(ctx, m, open)
		}
		s.update(func() {
			m.catching = false
			if ctx.Err() != nil {
				return
			}
			if err != nil || m.unopened {
				s.mendLater(ctx, m)
				return
			}
			m.mendRest.answered()
			m.stale = false
			if from, _ := m.missing(); from != m.unsure {
				m.gaveUp = from
			}
		})
	}()
}

// takePage takes a page of turns in, its turns named on the rail. The newest turn is the
// follower's: a page asked before its last frame is older, and does not take it back.
func (m *chatModel) takePage(p blockPage) {
	rows := make([]StreamCheckpoint, 0, len(p.Blocks))
	blocks := make([]TraceBlock, 0, len(p.Blocks))
	for _, b := range p.Blocks {
		if b.Ordinal == m.unsure {
			m.unsure = 0
		}
		if held := m.loadedAt(b.Ordinal); held != nil && m.live == held.ID {
			continue
		}
		blocks = append(blocks, b)
		if m.identityOf(b.Ordinal) != b.ID {
			rows = append(rows, railRow(b))
		}
	}
	m.index = mergeIndex(m.index, rows)
	p.Blocks = blocks
	m.ingest(p)
}

func railRow(b TraceBlock) StreamCheckpoint {
	return StreamCheckpoint{Identity: b.ID, Ordinal: b.Ordinal, StartedAt: b.StartedAt, EndedAt: b.EndedAt, PromptHead: headOf(b.Prompt), File: b.File}
}
