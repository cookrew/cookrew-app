package app

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// A SLIP READS THE END OF ITS AGENT'S LEDGER, NOT THE LEDGER.
//
// WHAT WAS MEASURED (2026-12-26, one Mac, 176 agents). Every agent gone offline was asked for
// all its turns, to learn whether its last reply was read, and every slip again each time its
// turn moved on. The machine's own page, opened in a browser, asked for 252 ledgers in its
// first twenty seconds: 20.0 MB of answers. One step of the agent with the longest ledger was
// 2.83 MB. A slip draws its round, and an agent at rest needs its last reply: on the same
// ledgers the newest turn of each is 0.61 MB in all, and the longest one's newest eight 19 KB.
//
// THE RUNGS. An agent at rest is asked for its newest turn; a slip for its newest eight. A remote
// reader then takes older pages of eight; sources without older pages widen to thirty-two, then all.
// More is asked for only while the one held does not
// say what is read from it (slipReplyHeld, slipRoundHeld), so what is drawn from the end of a
// ledger is what the whole ledger draws: slip_tail_test.go holds the two against each other.
// The daemon has answered a tail since 2026-07 (GET /turns?limit=), so nothing of it changed.

const (
	// slipTailAll is the whole ledger: what a slipHist made without a tail holds.
	slipTailAll = 0
	// slipTailRest is what an agent at rest is asked for: whether its last reply was read.
	slipTailRest = 1
	// slipTailRound is what a slip is asked for: the round it stands in.
	slipTailRound = 8
	// slipTailMore is the next tail, for a round longer than that.
	slipTailMore = 32
	// slipTailNone: no answer is held yet.
	slipTailNone = -1
)

// slipHist is the end of an agent's ledger as a slip reads it (turn:list), and the turn it was read at.
type slipHist struct {
	records []source.TurnRecord
	at      string
	// tail is how many of the newest turns were last asked for, and got how many `records`
	// answers (slipTailAll: every one); more says the ledger holds turns before them.
	tail, got int
	more      bool
	tag       string // validator for the page in records (size got), never the requested tail
	read      uint64 // an earlier answer can land after a newer request at the same turn stamp
	// told is what the agent's machine said of its newest reply when `records` were asked for
	// (FleetAgent.LastReply; nil: nothing). slip_told.go reads which of the two is the newer by it.
	told *FleetLastReply
	// Its long prompts are cut (prompt_cut.go): the page that landed, what they were last looked
	// up in, and those being read whole.
	landed uint64
	// asking: the last page is still on its way. askedOlder distinguishes a retry of that
	// page from a new tail. moved remembers a change while the first page was on its way.
	asking      bool
	askedOlder  bool
	legacyPages bool // the machine returned its newest page instead of honouring beforeIndex
	cancelPage  context.CancelFunc
	moved       string
	held        time.Time // since when its first page waits for those in sight (slip_view.go)
	fails       int       // how often the page last asked for did not come (slip_again.go)
	known       promptsKnown
	reads       map[string]*promptRead
}

// slipTailCovers is whether a tail of `have` turns holds a tail of `need`.
func slipTailCovers(have, need int) bool {
	return have == slipTailAll || need != slipTailAll && have >= need
}

// slipTailAfter is the tail asked for when `tail` was not enough.
func slipTailAfter(tail int) int {
	switch {
	case tail == slipTailAll || tail >= slipTailMore:
		return slipTailAll
	case tail >= slipTailRound:
		return slipTailMore
	}
	return slipTailRound
}

// slipAt names the turn a stands in: the ledger is read again when it changes.
func (s *Store) slipAt(a FleetAgent) string {
	if act := s.activityOf(a); act != nil {
		return fmt.Sprint(act.TurnCount, act.Phase, s.slipSince(a))
	}
	return a.Phase
}

// slipTurns is the end of a's ledger that holds its round, read when the slip first shows and
// again each time its turn moves on (another turn, or this one ending).
func (s *Store) slipTurns(a FleetAgent) []source.TurnRecord {
	return s.slipTail(a, slipTailRound, func(recs []source.TurnRecord) bool { return s.slipRoundHeld(a, recs) })
}

// slipLastTurns is the end of a's ledger that holds its newest reply: all an agent at rest is asked for.
func (s *Store) slipLastTurns(a FleetAgent) []source.TurnRecord {
	return s.slipTail(a, slipTailRest, slipReplyHeld)
}

// slipTail is the newest turns of a's ledger: at least `least` of them, and more while the
// ledger has more and `enough` says those held do not hold what the caller reads.
func (s *Store) slipTail(a FleetAgent, least int, enough func([]source.TurnRecord) bool) []source.TurnRecord {
	if s.slips.hist == nil {
		s.slips.hist = map[string]*slipHist{}
	}
	h := s.slips.hist[a.ID]
	if h == nil {
		h = &slipHist{at: "-", tail: least, got: slipTailNone}
		s.slips.hist[a.ID] = h
	}
	s.slipKnown(a.ID, h, nil)
	turns, ok := s.src.(source.Turns)
	tails, tailed := s.src.(source.TurnTails)
	at := s.slipAt(a)
	pages, remote := s.src.(source.OlderTurnPages)
	paged := remote && !h.legacyPages
	want, beforeIndex, older := h.tail, 0, false
	limit := 15 * time.Second
	switch {
	case !tailed:
		want = slipTailAll // a source with no tails to give answers the ledger, once
	case !slipTailCovers(h.tail, least):
		want = least
	case paged && h.got != slipTailNone && h.at != at:
		// A turn that moved: all that is held is read again from the newest, in one page, so that
		// no earlier reply leaves the feed while its page comes a second time.
		want = max(least, h.got)
	case paged && h.at == at && (h.asking || h.fails > 0):
		// A retry belongs to the exact page that did not come, not the
		// next older one inferred from some previously held records.
		older = h.askedOlder
		if older {
			beforeIndex = h.records[0].Index
		}
	case paged && h.landed == h.read && h.got >= least && h.more && len(h.records) > 0 && !enough(h.records):
		beforeIndex, older = h.records[0].Index, true
		want = h.got + slipTailRound
	case !paged && h.got == h.tail && h.more && !enough(h.records):
		want = slipTailAfter(h.tail)
	}
	if remote {
		limit = api.GrowingReadLimit
	}
	if !ok {
		return h.records
	}
	if h.asking && h.got == slipTailNone && h.at != "-" && h.tail == want {
		// THE FIRST PAGE IS LET COME. As a feed opens the fleet names its agents and their reports
		// follow, which alone changes slipAt: the page was asked for twice, and the first answer
		// thrown away. A turn that did move is read when this page is here: h stands at the turn it
		// was asked at, so the page is asked for again, with its tag, for nothing if it is the same.
		h.moved = at
		return h.records
	}
	if h.at == "-" && h.got == slipTailNone && least == slipTailRound && !s.slipFirstGoes(a.ID, h) {
		return h.records
	}
	again := h.at == at && h.tail == want
	if again && !s.slipAgainNow(h) {
		return h.records
	}
	h.at, h.tail = at, want
	if !again {
		h.fails = 0 // another ask, on its way: not one that failed
	}
	if remote && h.cancelPage != nil {
		h.cancelPage()
		if !again && s.slips.again.out == h {
			s.slips.again.out = nil
		}
	}
	h.read++
	h.asking, h.askedOlder, h.moved = true, older, ""
	read := h.read
	id, told := a.ID, a.LastReply
	validator, validates := s.src.(source.TurnTailValidator)
	tag := ""
	if h.got == want && want != slipTailAll {
		tag = h.tag
	}
	var pageCtx context.Context
	var cancel context.CancelFunc
	if remote && s.ctx != nil {
		pageCtx, cancel = context.WithTimeout(s.ctx, limit)
		h.cancelPage = cancel
	}
	cardCallWithin(s, limit, func(ctx context.Context) (source.ValidatedTurnTail, error) {
		if pageCtx != nil {
			defer cancel()
			ctx = pageCtx
		}
		if older {
			tail, err := pages.OlderTurnPage(ctx, id, slipTailRound, beforeIndex)
			return source.ValidatedTurnTail{TurnTail: tail}, err
		}
		if want == slipTailAll {
			list, err := turns.ListTurns(ctx, id)
			return source.ValidatedTurnTail{TurnTail: source.TurnTail{Turns: list, Total: len(list)}}, err
		}
		if validates {
			return validator.RevalidateTurnTail(ctx, id, want, tag)
		}
		tail, err := tails.ListTurnTail(ctx, id, want)
		return source.ValidatedTurnTail{TurnTail: tail}, err
	}, func(tail source.ValidatedTurnTail, err error) {
		current := h.read == read && s.slips.hist[id] == h && h.at == at && h.tail == want
		if remote && h.read != read {
			return // a newer request already took its place and released its retry slot
		}
		if h.read == read {
			h.asking, h.cancelPage = false, nil
		}
		if current && err != nil && h.moved != "" {
			h.at = h.moved // what is asked for again is this turn's page
		}
		s.slipAnswered(h, again, current, err)
		if err != nil || !current {
			return
		}
		if tail.Unchanged {
			// This read confirms the page we already have. Refresh the fleet fact it was read against.
			h.told, h.landed = told, read
			return
		}
		before := h.records
		if older {
			// An older response must advance the cursor. An empty page or a
			// server ignoring beforeIndex must not make us ask it forever.
			h.more = false
			if len(tail.Turns) == 0 {
				return
			}
			if tail.Turns[len(tail.Turns)-1].Index >= beforeIndex {
				// Older machines may ignore beforeIndex. Use their widening
				// tail reads rather than silently lose part of the round.
				h.legacyPages, h.more, h.tail = true, true, h.got
				return
			}
			h.records = slices.Concat(tail.Turns, before)
			h.more = tail.Offset > 0
			h.got = want
		} else {
			h.records, h.got, h.more, h.told = tail.Turns, want, tail.Total > len(tail.Turns), told
		}
		h.tag, h.landed = tail.Tag, read
		s.slipKnown(id, h, before)
	})
	return h.records
}

// slipReplied is a turn that was answered with words.
func slipReplied(r source.TurnRecord) bool { return strings.TrimSpace(r.Reply) != "" }

// slipReplyHeld is whether recs hold the ledger's newest reply (slipUnreadOffline reads its mark).
func slipReplyHeld(recs []source.TurnRecord) bool {
	for _, r := range recs {
		if slipReplied(r) {
			return true
		}
	}
	return false
}

// slipRoundHeld is whether recs, the end of a's ledger, hold everything a slip reads from the
// whole of it: the round a stands in and the turn answered before it.
//
// Two answered prompts, not counting a last turn still open: the later is where the round just
// answered ends (slipRoundFrom) and where a round rebuilt from the ledger begins after
// (chatRoundRecords); the earlier is where that one begins. A round heard live begins at its
// own first prompt, so the turn before that prompt has to be among them too.
func (s *Store) slipRoundHeld(a FleetAgent, recs []source.TurnRecord) bool {
	if len(recs) == 0 {
		return false
	}
	if h := s.slips.heard[a.ID]; h != nil && h.roundKnown && h.roundStart > 0 {
		if first := recs[0]; first.StartedAt >= h.roundStart || first.EndedAt > h.roundStart {
			return false
		}
	}
	answered := 0
	for i, r := range recs {
		if i == len(recs)-1 && turnRecordOpen(r) {
			continue
		}
		if realPrompt(r.Prompt) && slipReplied(r) {
			answered++
		}
	}
	return answered >= 2
}
