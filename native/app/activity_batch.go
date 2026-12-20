package app

import (
	"context"
	"encoding/json"
	"sync"
	"time"
)

// ACTIVITY IS FOLDED IN BATCHES (owner 12-20: the app held most of a core while nobody touched
// it). Every terminal's activity came as its own update, and an update builds the whole page:
// with a dozen agents working the stream carries 16 a second, most of them one terminal's
// line count moving on. They are now decoded off the UI's thread and folded together, in the
// order they came: the first after a quiet stretch at once, the ones that follow at most once
// every activityEvery.

// activityEvery is how often a busy stream of activity is folded into the page.
const activityEvery = 200 * time.Millisecond

type activityBatch struct {
	mu      sync.Mutex
	pending []Activity
	asked   bool      // a fold is on its way
	last    time.Time // when the last fold ran
}

// hearActivity takes one terminal's activity off the stream and asks for a fold unless one is
// on its way.
func (s *Store) hearActivity(ctx context.Context, update Updater, payload json.RawMessage) {
	var a Activity
	if json.Unmarshal(payload, &a) != nil || a.TerminalID == "" {
		return
	}
	b := &s.heard
	b.mu.Lock()
	b.pending = append(b.pending, a)
	if b.asked {
		b.mu.Unlock()
		return
	}
	b.asked = true
	wait := activityEvery - time.Since(b.last)
	b.mu.Unlock()
	fold := func() { update(func() { s.foldActivity(ctx) }) }
	if wait <= 0 {
		fold()
		return
	}
	time.AfterFunc(wait, fold)
}

// foldActivity folds what was heard since the last fold, on the UI's thread.
func (s *Store) foldActivity(ctx context.Context) {
	b := &s.heard
	b.mu.Lock()
	heard := b.pending
	b.pending, b.asked, b.last = nil, false, time.Now()
	b.mu.Unlock()
	if ctx.Err() != nil {
		return
	}
	for _, a := range heard {
		if s.aheadReport(a) {
			continue
		}
		s.slipHeardActivity(a)
		s.putActivity(a)
		s.heardActivity(a)
	}
}
