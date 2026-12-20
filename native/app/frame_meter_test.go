package app

import (
	"testing"
	"time"
)

// A minute of many built frames is recorded with their gaps, who asked and what was heard;
// a quiet minute is not.
func TestFrameMeterRecordsABusyMinute(t *testing.T) {
	got := make(chan frameRecord, 2)
	m := &frameMeter{write: func(r frameRecord) { got <- r }}
	update := m.counting(func(fn func()) { fn() })
	now := time.Unix(1_800_000_000, 0)
	for i := 0; i < 1500; i++ { // 25 a second for a minute
		m.built(now.Add(time.Duration(i) * 40 * time.Millisecond))
		if i%5 == 0 {
			m.hears("activity")
			update(func() {})
		}
	}
	m.built(now.Add(time.Minute))
	select {
	case r := <-got:
		if r.Builds != 1501 || r.Gaps["under60ms"] != 1500 || r.Heard["activity"] != 300 {
			t.Fatalf("the busy minute reads %+v", r)
		}
		if len(r.Asks) != 1 {
			t.Fatalf("the updates were asked from one line, got %v", r.Asks)
		}
		for site, n := range r.Asks {
			if n != 300 || site[:len("frame_meter_test.go:")] != "frame_meter_test.go:" {
				t.Fatalf("the updates are counted as %v", r.Asks)
			}
		}
	case <-time.After(time.Second):
		t.Fatal("a minute of 1500 built frames left no record")
	}
	// The next minute is quiet: one frame a second.
	for i := 1; i <= 61; i++ {
		m.built(now.Add(time.Minute + time.Duration(i)*time.Second))
	}
	select {
	case r := <-got:
		t.Fatalf("a quiet minute was recorded: %+v", r)
	case <-time.After(50 * time.Millisecond):
	}
}
