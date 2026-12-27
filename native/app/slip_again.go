package app

import (
	"errors"
	"net/http"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A PAGE OF THE FEED THAT DID NOT COME IS ASKED FOR AGAIN. It was asked for once a turn, so a short
// break of the line as the feed opened, or a line too slow for all its pages at once, left out the
// round's earlier replies until each agent's next turn (measured 2026-12-27: none in 60 s after a
// break of 5 s). The failed ones are asked again one at a time for the whole feed: together they
// would share a slow line and run out of time together again, and a dead line is asked for one page,
// not for ten. One that comes lets the next go at once; one that fails makes them all wait longer.
// Only a page something still draws is asked for (slipTail is called by what draws it).

// slipAgainWaits is how long the feed waits after 1, 2, … asks again that failed; the last one stays.
var slipAgainWaits = []time.Duration{2 * time.Second, 4 * time.Second, 8 * time.Second, 16 * time.Second, 30 * time.Second}

// slipAgainTaken is how long the page named has to be drawn and asked for, before another is named.
const slipAgainTaken = time.Second

// slipAgain is the feed's one turn to ask again.
type slipAgain struct {
	out   *slipHist // the page asked for again and not answered yet
	next  *slipHist // of the failed pages a frame draws, the one that failed least
	named bool      // next has the turn, up to until
	tries int       // asks again that failed in a row
	due   time.Time // nothing before this
	until time.Time
}

// slipAgainNow is whether h, whose page failed, is asked for again now. The frame that finds the
// turn free only names the pages it draws, and the next one asks for the one that failed least: a
// page that always fails keeps no other waiting.
func (s *Store) slipAgainNow(h *slipHist) bool {
	again, now := &s.slips.again, time.Now()
	if h.fails == 0 || again.out != nil || now.Before(again.due) {
		return false
	}
	switch {
	case again.named && now.Before(again.until):
		if again.next != h {
			return false
		}
		again.out, again.next, again.named = h, nil, false
		return true
	case again.next == nil || again.named: // nobody yet, or one no longer drawn
		again.next, again.named = h, false
		s.chatLater(0, func() { again.named, again.until = again.next != nil, time.Now().Add(slipAgainTaken) })
		s.wakeAfter(slipAgainTaken)
	case h.fails < again.next.fails:
		again.next = h
	}
	return false
}

// slipAnswered is the answer to an ask for h: whether it was an ask again, and what came of it.
// current is whether the answer is of the page h waits for.
func (s *Store) slipAnswered(h *slipHist, asked, current bool, err error) {
	again := &s.slips.again
	if asked && again.out == h {
		again.out = nil
	}
	if err == nil {
		again.tries, again.due = 0, time.Time{} // the line works: the next one may go
	}
	if !current {
		return
	}
	if err == nil || slipRefused(err) {
		h.fails = 0
		return
	}
	h.fails++
	if asked {
		again.tries++
	}
	wait := slipAgainWaits[min(again.tries, len(slipAgainWaits)-1)]
	again.due = time.Now().Add(wait)
	s.wakeAfter(wait)
}

// slipLineBack asks for the failed pages at once when the machine's stream is back.
func (s *Store) slipLineBack() {
	if s.Link == string(api.Live) {
		s.slips.again.tries, s.slips.again.due = 0, time.Time{}
	}
}

// slipRefused is a machine that answered, and will answer the same again.
func slipRefused(err error) bool {
	var said *api.HTTPError
	if !errors.As(err, &said) {
		return false
	}
	switch said.Status {
	case http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusGone:
		return true
	}
	return false
}
