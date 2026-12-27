package app

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// failingTails answers a page as fail says, and keeps who was asked.
type failingTails struct {
	mu    sync.Mutex
	asked []string
	fail  func(id string, nth int) error // nth ask for id, from 1
}

func (f *failingTails) RevalidateTurnTail(_ context.Context, id string, _ int, _ string) (source.ValidatedTurnTail, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, id)
	n := 0
	for _, a := range f.asked {
		if a == id {
			n++
		}
	}
	if err := f.fail(id, n); err != nil {
		return source.ValidatedTurnTail{}, err
	}
	turns := ledgerOf(3)
	turns[1].Reply = "the earlier answer"
	return source.ValidatedTurnTail{TurnTail: source.TurnTail{Turns: turns, Total: 3}}, nil
}

func (f *failingTails) WholeTurn(context.Context, string, int) (source.TurnRecord, error) {
	return source.TurnRecord{}, errors.New("not asked here")
}

func (f *failingTails) asks() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.asked...)
}

type failingSource struct {
	*tailSource
	*failingTails
}

var errLine = errors.New("the line is down")

// failingFeed is a feed of agents whose pages fail as said. draw is a frame that draws them all, and
// the asks it leads to, answered.
func failingFeed(t *testing.T, agents int, fail func(string, int) error) (s *Store, src *failingTails, draw func()) {
	src = &failingTails{fail: fail}
	s, desk := tailStore(t, failingSource{&tailSource{accountSource: &accountSource{}}, src})
	frame := func() {
		for i := range agents {
			s.slipTurns(FleetAgent{ID: fmt.Sprint("a", i), Phase: "replied"})
		}
	}
	return s, src, func() {
		for quiet := 0; quiet < 3; { // the frame, and those its answers and timers lead to
			frame()
			select {
			case fn := <-desk.updates:
				fn()
				quiet = 0
			case <-time.After(15 * time.Millisecond):
				quiet++
			}
		}
	}
}

func TestAPageThatFailedIsAskedForAgain(t *testing.T) {
	s, src, draw := failingFeed(t, 1, func(_ string, nth int) error {
		if nth == 1 {
			return context.DeadlineExceeded
		}
		return nil
	})
	draw()
	draw()
	if got := src.asks(); len(got) != 1 {
		t.Fatalf("asked again at once: %v", got)
	}
	if wait := time.Until(s.slips.again.due); wait < time.Second || wait > slipAgainWaits[0] {
		t.Fatalf("the next in %v", wait)
	}
	s.slips.again.due = time.Time{}
	draw()
	if got := src.asks(); len(got) != 2 || len(s.slips.hist["a0"].records) != 3 {
		t.Fatalf("asked %v, holds %d turns", got, len(s.slips.hist["a0"].records))
	}
	draw()
	if got := src.asks(); len(got) != 2 {
		t.Fatalf("a page that came was asked for again: %v", got)
	}
}

// Ten agents on a dead line: one ask a wait for all of them, the waits growing to the last.
func TestADeadLineIsAskedForOnePageAtATime(t *testing.T) {
	up := false
	s, src, draw := failingFeed(t, 10, func(string, int) error {
		if up {
			return nil
		}
		return errLine
	})
	draw()
	if got := len(src.asks()); got != 10 {
		t.Fatalf("the feed asked for %d pages", got)
	}
	again := map[string]int{}
	for i := range 10 {
		s.slips.again.due = time.Time{}
		draw()
		got := src.asks()
		if len(got) != 11+i {
			t.Fatalf("wait %d: %d asks", i+1, len(got)-10-i)
		}
		again[got[len(got)-1]]++
		want := slipAgainWaits[min(i+1, len(slipAgainWaits)-1)]
		if wait := time.Until(s.slips.again.due); wait > want || wait < want-time.Second {
			t.Fatalf("after %d that failed the next is in %v, want %v", i+1, wait, want)
		}
	}
	if len(again) != 10 {
		t.Fatalf("not each in its turn: %v", again)
	}
	// The line is back: one that comes lets the others follow, with no wait between them.
	up = true
	s.slips.again.due = time.Time{}
	draw()
	if got := len(src.asks()); got != 30 {
		t.Fatalf("%d asks after the line came back, want 10", got-20)
	}
	for id, h := range s.slips.hist {
		if len(h.records) != 3 {
			t.Fatalf("%s holds %d turns", id, len(h.records))
		}
	}
}

// A page that never comes leaves the turn to the others.
func TestAPageThatNeverComesKeepsNoOtherWaiting(t *testing.T) {
	s, src, draw := failingFeed(t, 3, func(id string, nth int) error {
		if id == "a0" || nth < 3 {
			return errLine
		}
		return nil
	})
	for range 6 {
		draw()
		s.slips.again.due = time.Time{}
	}
	for _, id := range []string{"a1", "a2"} {
		if len(s.slips.hist[id].records) != 3 {
			t.Fatalf("%s waits behind a0: asked %v", id, src.asks())
		}
	}
}

func TestARefusalIsNotAskedAgain(t *testing.T) {
	s, src, draw := failingFeed(t, 1, func(string, int) error { return fmt.Errorf("turns: %w", &api.HTTPError{Status: 403}) })
	for range 3 {
		draw()
		s.slips.again.due = time.Time{}
	}
	if got := src.asks(); len(got) != 1 {
		t.Fatalf("a refusal was asked again: %v", got)
	}
}

// failingAnywhere is a store's source whose pages fail at first.
type failingAnywhere struct {
	remoteLike
	*failingTails
}

func (failingAnywhere) ForkTerminal(context.Context, string, *int) error { return nil }
func (f failingAnywhere) ListTurns(context.Context, string) ([]source.TurnRecord, error) {
	return nil, errLine
}
func (f failingAnywhere) ListTurnTail(context.Context, string, int) (source.TurnTail, error) {
	return source.TurnTail{}, errLine
}

func TestAFeedWhosePagesFailedReadsOnOnEverySource(t *testing.T) {
	asShipped(t)
	before := slipAgainWaits
	slipAgainWaits = []time.Duration{30 * time.Millisecond}
	t.Cleanup(func() { slipAgainWaits = before })
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		src := &failingTails{fail: func(_ string, nth int) error {
			if nth <= 2 {
				return errLine
			}
			return nil
		}}
		like := remoteLike{&accountSource{fx: loadFixture(t)}}
		s.src = failingAnywhere{like, src}
		a := chatAgentNamed(t, s, "Checker")
		for i := range s.openWorkspace().Agents {
			if x := &s.openWorkspace().Agents[i]; x.ID == a.ID {
				x.Phase = "replied"
			}
		}
		s.slips.hist, s.slips.heard = nil, nil
		s.slips.jump = a.ID
		for range 30 {
			sw.settle()
			if strings.Contains(strings.Join(tt.Texts(), "\n"), "answer 3") {
				return
			}
		}
		t.Fatalf("the pages did not come: asked %v, %q", src.asks(), tt.Texts())
	})
}

// The page as it runs: its stream says the line is back, and nothing waits out what a dead line cost.
func TestALineThatIsBackIsAskedAtOnce(t *testing.T) {
	src := &saidSource{accountSource: &accountSource{fx: loadFixture(t)}, say: make(chan source.Change)}
	updates := make(chan func(), 4096)
	s := &Store{stop: StopAgents}
	s.Run(t.Context(), src, func(fn func()) { updates <- fn })
	for _, c := range []struct {
		link  string
		waits bool
	}{{"reconnecting", true}, {"live", false}} {
		s.slips.again.tries, s.slips.again.due = 4, time.Now().Add(slipAgainWaits[4])
		src.say <- source.Change{Kind: source.LinkChanged, Payload: []byte(`"` + c.link + `"`)}
		for s.Link != c.link {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(testSlow * 10 * time.Second):
				t.Fatalf("the link did not come to %q", c.link)
			}
		}
		if waits := time.Now().Before(s.slips.again.due); waits != c.waits || (s.slips.again.tries > 0) != c.waits {
			t.Fatalf("%s: waits %v after %d tries", c.link, waits, s.slips.again.tries)
		}
	}
}
