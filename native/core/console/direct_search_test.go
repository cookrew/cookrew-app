package console

import (
	"context"
	"io"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// heldSession is a session some other program holds: here, only told what to do.
type heldSession struct {
	rehomed atomic.Int32
	ended   chan struct{}
}

func (s *heldSession) Done() <-chan struct{} { return s.ended }
func (s *heldSession) Rehome()               { s.rehomed.Add(1) }
func (s *heldSession) Closed() bool {
	select {
	case <-s.ended:
		return true
	default:
		return false
	}
}

// The search needs no Relay: a session, a dial, and a rest of the caller's own.
func TestTheSearchServesAnySession(t *testing.T) {
	session := &heldSession{ended: make(chan struct{})}
	rest := &Relay{} // only its rest is used
	rest.Rest(true)
	var mu sync.Mutex
	var said []string
	say := func(word string) { mu.Lock(); said = append(said, word); mu.Unlock() }
	saw := func(word string) bool { mu.Lock(); defer mu.Unlock(); return slices.Contains(said, word) }
	var dials atomic.Int32
	search := &directSearch{
		machine: macID, session: session, rest: &rest.rest, every: 10 * time.Millisecond,
		public: func() bool { return false },
		dial: func(context.Context, string, bool, DirectKnock) (DirectLine, error) {
			if dials.Add(1) == 1 {
				return nil, io.ErrUnexpectedEOF
			}
			return &fakeDirect{done: make(chan struct{})}, nil
		},
		took: func(DirectLine) { say("took") },
		left: func(line DirectLine) { say("left"); line.Close() },
		held: func(why string) { say("held:" + why) },
		tell: func(steps ...directStep) {
			for _, s := range steps {
				say(strings.TrimSpace(s.Step + " " + s.Why))
			}
		},
	}
	over := make(chan struct{})
	go func() { search.run(); close(over) }()
	time.Sleep(100 * time.Millisecond)
	if dials.Load() != 0 {
		t.Fatal("it dialled at rest")
	}
	rest.Rest(false)
	waitFor(t, "a line after a miss", func() bool { return saw("missed failed") && saw("held:") && saw("took") })
	rest.Rest(true)
	waitFor(t, "the line let go at rest", func() bool { return saw("left") && saw("ended at rest") })
	if session.rehomed.Load() != 2 {
		t.Errorf("the session was moved %d times, want onto the line and off it", session.rehomed.Load())
	}
	close(session.ended)
	select {
	case <-over:
	case <-time.After(3 * time.Second):
		t.Fatal("the search outlived its session")
	}
}
