package app

import (
	"context"
	"sync"
	"testing"
	"time"
)

// in-flight.ts · skipWhileOut: a turn whose last run is still out is skipped, for at most the hold;
// once answered (a failure too) the next runs.
func TestSkipWhileOut(t *testing.T) {
	now := time.Unix(1000, 0)
	updates := make(chan func(), 8)
	k := &skipWhileOut{now: func() time.Time { return now }, hold: 30 * time.Second, update: func(fn func()) { updates <- fn }}
	answer := make(chan struct{})
	ran := 0
	task := func() error { ran++; <-answer; return nil }
	if !k.run(task) {
		t.Fatal("the first did not run")
	}
	now = now.Add(3 * time.Second)
	if k.run(task) {
		t.Fatal("ran while the last was out")
	}
	now = now.Add(28 * time.Second) // past the hold: runs though the first is still out
	if !k.run(func() error { return nil }) {
		t.Fatal("held past the hold")
	}
	close(answer)
	(<-updates)() // the first's answer, late: it releases nothing of the second's
	(<-updates)() // the second's: released
	if !k.run(func() error { return nil }) {
		t.Fatal("not released after its answer")
	}
	(<-updates)()
}

type beaconRecorder struct {
	accountSource
	mu   sync.Mutex
	sent []map[string]any
}

func (b *beaconRecorder) Beacon(_ context.Context, v any) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.sent = append(b.sent, v.(map[string]any))
	return nil
}

func (b *beaconRecorder) count() int { b.mu.Lock(); defer b.mu.Unlock(); return len(b.sent) }

// startPhoneBeacon: a phone's page sends at once, then every 3 s; any other page never.
func TestBeaconFromAPhonePageOnly(t *testing.T) {
	for _, phone := range []bool{true, false} {
		src := &beaconRecorder{accountSource: accountSource{fx: loadFixture(t)}}
		ctx, cancel := context.WithCancel(context.Background())
		updates := make(chan func(), 256)
		s := &Store{PhonePage: phone, src: src, ctx: ctx, update: func(fn func()) { updates <- fn }}
		s.RunBeacon(ctx, func() map[string]any { return map[string]any{"t": 1} })
		deadline := time.After(beaconEvery + 500*time.Millisecond*testSlow)
	pump:
		for {
			select {
			case fn := <-updates:
				fn()
			case <-deadline:
				break pump
			}
		}
		cancel()
		if n := src.count(); phone && n < 2 || !phone && n != 0 {
			t.Fatalf("phone %v: %d beacons", phone, n)
		}
	}
}
