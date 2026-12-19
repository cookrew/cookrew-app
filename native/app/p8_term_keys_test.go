package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The tray's keys on the real box (VoiceBar.tsx · TermKeys): a tap lands on release, a
// finger that slides off sends nothing, a held arrow repeats until let go, and a
// leaned-on Escape stays one Escape.
func TestTrayKeysGesture(t *testing.T) {
	src := &promptSource{accountSource: &accountSource{fx: loadFixture(t)}}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	drain := func(d time.Duration) {
		end := time.After(d)
		for {
			select {
			case fn := <-updates:
				fn()
			case <-end:
				return
			}
		}
	}
	for s.localMachine() == nil || s.localMachine().Snapshot == nil || s.Workspace == nil {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("no crew")
		}
	}
	s.openFull("rr-reviewer")
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	count := func(seq string) int {
		return strings.Count(src.typedNow(), "rr-reviewer:"+seq+"|") + map[bool]int{true: 1, false: 0}[strings.HasSuffix(src.typedNow(), "rr-reviewer:"+seq)]
	}
	at := func(label string) (float32, float32) {
		t.Helper()
		r, ok := tt.Find(label)
		if !ok {
			t.Fatalf("no %q: %q", label, tt.Texts())
		}
		return r.X + r.W/2, r.Y + r.H/2
	}
	settle := func() { drain(150 * time.Millisecond * testSlow); tt.Frame() }

	// A tap: nothing on the press, the key on the release.
	x, y := at("Arrow left")
	tt.Press(x, y)
	// Looked at well inside the hold's 450 ms (a settle stretched by testSlow would outrun it).
	drain(keyRepeatDelay / 3)
	tt.Frame()
	if n := count("\x1b[D"); n != 0 {
		t.Fatalf("the press sent ← %d times", n)
	}
	tt.Release(x, y)
	settle()
	if n := count("\x1b[D"); n != 1 {
		t.Fatalf("a tap sent ← %d times: %q", n, src.typedNow())
	}

	// A finger that meets the row on its way elsewhere: off past the slop, nothing.
	x, y = at("Arrow right")
	tt.Press(x, y)
	tt.Move(x+20, y)
	tt.Release(x+20, y)
	settle()
	if n := count("\x1b[C"); n != 0 {
		t.Fatalf("a slide sent → %d times", n)
	}

	// Held: once at 450 ms, then ~14 a second until let go, and no more after.
	x, y = at("Arrow up")
	tt.Press(x, y)
	drain(keyRepeatDelay + 8*keyRepeatRate + 100*time.Millisecond)
	tt.Release(x, y)
	settle()
	held := count("\x1b[A")
	if held < 4 {
		t.Fatalf("a held ↑ sent %d", held)
	}
	drain(5 * keyRepeatRate)
	if n := count("\x1b[A"); n != held {
		t.Fatalf("↑ went on after the release: %d then %d", held, n)
	}

	// Escape leaned on: one Escape, on the release.
	x, y = at("Escape")
	tt.Press(x, y)
	drain(keyRepeatDelay + 5*keyRepeatRate)
	tt.Release(x, y)
	settle()
	if n := count("\x1b"); n != 1 {
		t.Fatalf("a held Escape sent %d: %q", n, src.typedNow())
	}
}
