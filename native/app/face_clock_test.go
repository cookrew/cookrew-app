package app

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

// The face clock asks for one frame at a time. Before: a no-op update every
// 40 ms while a face moved, queued whether the last had run or not. Under
// -race the UI thread fell behind, the 64-slot updater of a flow test filled
// with them in ~2.6 s, and a thumb's Draw (prompt_pictures.go) blocked on its
// own update inside the frame that was the channel's only reader:
// TestGlobalPromptWorks hung (0.7.5's pre-tag -race run, dev 61483ab9).
func TestFaceClockAsksOneFrameAtATime(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{}
	s.update = func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	}
	// Faces that move, drawn again and again, while nobody runs the updates (a slow UI thread).
	var drawing atomic.Bool
	drawing.Store(true)
	go func() {
		for drawing.Load() && ctx.Err() == nil {
			s.m15.faceDrawn.Store(true)
			time.Sleep(10 * time.Millisecond)
		}
	}()
	go s.runFaceClock(ctx)
	time.Sleep(3 * time.Second)
	if n := len(updates); n != 1 {
		t.Fatalf("%d face-clock frames queued while the UI thread was busy, want 1", n)
	}
	// What a frame asks for itself (a picture's read) still finds room at once.
	select {
	case updates <- func() {}:
	case <-time.After(100 * time.Millisecond):
		t.Fatal("a picture's update blocked behind the face clock")
	}
	// The UI thread catches up: the clock goes on asking while the faces move.
	run := func(d time.Duration) int {
		n := 0
		for end := time.Now().Add(d); time.Now().Before(end); {
			select {
			case fn := <-updates:
				fn()
				n++
			case <-time.After(5 * time.Millisecond):
			}
		}
		return n
	}
	if n := run(400 * time.Millisecond); n < 4 {
		t.Fatalf("only %d frames in 400 ms while faces moved", n)
	}
	// The faces stop: one more frame after the last that moved, then none.
	drawing.Store(false)
	run(300 * time.Millisecond)
	if n := run(300 * time.Millisecond); n != 0 {
		t.Fatalf("%d frames asked after the faces stopped", n)
	}
}
