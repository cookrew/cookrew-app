package app

import (
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// CHANGES OFF THE STREAM WAIT IN ONE LINE (12-25: with its window in front and two dozen
// agents working, the app held a quarter of a core). An update builds the whole page, and the
// frame meter counted 986 built frames in a minute, 768 of them asked by the stream: activity,
// folded in batches since 12-20, 275; the fleet 96; every other change one of its own, 397 (an
// agent's cursor on a browser card 259, a card's route 95, the route 29). They now wait in one
// line and are folded together, in the order they came: the first after a quiet stretch at
// once, the ones that follow at most once every streamEvery. A change somebody is looking for
// (a canvas, a note that opened, a native run: every kind streamWaits does not name) folds the
// line at once, after whatever waited before it, so nothing lands out of order.

const (
	// streamEvery is how often a busy stream is folded into the page.
	streamEvery = 200 * time.Millisecond
	// streamStall is how long an update that was asked for may stay away before the line asks
	// again: an update the window dropped must not hold every change after it.
	streamStall = 2 * time.Second
)

// streamLine holds the folds of the changes heard and not yet on the page.
type streamLine struct {
	mu      sync.Mutex
	pending []func()
	asked   bool      // an update that folds the line is on its way to the UI's thread
	askedAt time.Time // since when
	armed   bool      // a timer will ask for one
	round   int       // counts the folds: a timer armed before a fold has nothing to ask for after it
	last    time.Time // when the last fold ran
}

// streamWaits says whether a change of this kind waits for the line's next fold: it moves
// what is already on the page (an agent's row, its words, its route, its cursor on a card),
// and nobody is looking for it after a click or a key.
func streamWaits(kind source.Kind) bool {
	switch kind {
	case source.FleetChanged, source.ActivityChanged, source.UseSignalChanged, source.CardRouteChanged,
		source.RouteChanged, source.CableSignalChanged, source.SubagentsChanged, source.MonitorsChanged:
		return true
	}
	return false
}

// hear puts one change's fold at the end of the line and sees that the line gets folded: at
// once when the change cannot wait or the stream was quiet, else streamEvery after the last
// fold. A fold already on its way takes the change with it.
func (l *streamLine) hear(update Updater, fold func(), waits bool) {
	l.mu.Lock()
	l.pending = append(l.pending, fold)
	if l.asked && time.Since(l.askedAt) < streamStall {
		l.mu.Unlock()
		return
	}
	due := streamEvery - time.Since(l.last)
	if !waits || due <= 0 {
		l.asked, l.askedAt = true, time.Now()
		l.mu.Unlock()
		update(l.fold)
		return
	}
	if l.armed {
		l.mu.Unlock()
		return
	}
	l.armed = true
	round := l.round
	l.mu.Unlock()
	time.AfterFunc(due, func() {
		l.mu.Lock()
		if l.round != round || l.asked {
			// Folded since, or a fold is on its way: nothing is left for this timer to ask for.
			l.mu.Unlock()
			return
		}
		l.asked, l.askedAt = true, time.Now()
		l.mu.Unlock()
		update(l.fold)
	})
}

// fold runs what waits, in the order it came, on the UI's thread.
func (l *streamLine) fold() {
	l.mu.Lock()
	folds := l.pending
	l.pending, l.asked, l.armed, l.last = nil, false, false, time.Now()
	l.round++
	l.mu.Unlock()
	for _, fold := range folds {
		fold()
	}
}
