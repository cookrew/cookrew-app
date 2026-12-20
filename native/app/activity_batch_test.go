package app

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"
)

// A burst of activity is one update, not one each: the first is folded at once, the rest
// together a moment later, in the order they came.
func TestActivityIsFoldedInBatches(t *testing.T) {
	var mu sync.Mutex
	var asked []func()
	update := func(fn func()) { mu.Lock(); asked = append(asked, fn); mu.Unlock() }
	take := func() []func() {
		mu.Lock()
		defer mu.Unlock()
		fns := asked
		asked = nil
		return fns
	}
	ctx := context.Background()
	s := &Store{}
	hear := func(id string, turn int) {
		raw, _ := json.Marshal(map[string]any{"terminalId": id, "agent": true, "phase": "thinking", "turnCount": turn})
		s.hearActivity(ctx, update, raw)
	}

	hear("a", 1)
	first := take()
	if len(first) != 1 {
		t.Fatalf("the first activity asked for %d updates, want 1 at once", len(first))
	}
	first[0]()
	if got := s.Activity["a"].TurnCount; got != 1 {
		t.Fatalf("the first activity was not folded: turn %d", got)
	}

	for i := 2; i <= 40; i++ {
		hear(fmt.Sprintf("t%d", i%5), i)
	}
	hear("a", 41)
	hear("", 42)                                      // no terminal: dropped
	s.hearActivity(ctx, update, json.RawMessage(`{`)) // unreadable: dropped
	if now := take(); len(now) != 0 {
		t.Fatalf("a burst inside %v asked for %d updates at once, want none", activityEvery, len(now))
	}
	var later []func()
	for wait := time.Now().Add(5 * time.Second); len(later) == 0 && time.Now().Before(wait); time.Sleep(10 * time.Millisecond) {
		later = take()
	}
	if len(later) != 1 {
		t.Fatalf("the burst asked for %d updates, want 1", len(later))
	}
	later[0]()
	if got := s.Activity["a"].TurnCount; got != 41 {
		t.Fatalf("the burst's last word for a terminal did not win: turn %d, want 41", got)
	}
	if got := s.Activity["t0"].TurnCount; got != 40 {
		t.Fatalf("terminal t0 holds turn %d, want its last, 40", got)
	}
	if _, ok := s.Activity[""]; ok || len(s.Activity) != 6 {
		t.Fatalf("activities held: %d, want the 6 terminals'", len(s.Activity))
	}
	if more := take(); len(more) != 0 {
		t.Fatalf("%d updates asked with nothing heard", len(more))
	}
}

// A page that is closing folds nothing.
func TestActivityIsNotFoldedAfterTheEnd(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	s := &Store{}
	var fn func()
	s.hearActivity(ctx, func(f func()) { fn = f }, json.RawMessage(`{"terminalId":"a","phase":"thinking"}`))
	cancel()
	fn()
	if len(s.Activity) != 0 {
		t.Fatal("activity was folded after the page ended")
	}
}
