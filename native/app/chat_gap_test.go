package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// gapSource is a machine whose follower tells the newest turn only when the test looks: what
// happens between two looks is what a line that dropped, or a slow one, does not tell.
type gapSource struct {
	source.Source
	mu     sync.Mutex
	turns  []TraceBlock
	opened int
	sent   int // bytes of openings
	asked  []source.Cursor
	fails  int // so many pages fail first
	tails  chan json.RawMessage
}

func gapTurn(o int, id, reply string, final bool) TraceBlock {
	return TraceBlock{ID: id, Ordinal: o, Prompt: "Ask " + id, Reply: reply, Final: &final}
}

func (d *gapSource) add(from, to int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for o := from; o <= to; o++ {
		d.turns = append(d.turns, gapTurn(o, fmt.Sprintf("t%d", o), fmt.Sprintf("Said %d.", o), true))
	}
}

func (d *gapSource) tail() map[string]any {
	last := d.turns[len(d.turns)-1]
	return map[string]any{"block": last, "final": *last.Final, "total": len(d.turns)}
}

// look sends the follower what the record's newest turn is now.
func (d *gapSource) look() {
	d.mu.Lock()
	raw, _ := json.Marshal(d.tail())
	d.mu.Unlock()
	d.tails <- raw
}

func (d *gapSource) StreamOpenWithWindow(_ context.Context, id, tag string) (api.Tagged, error) {
	if id != "rr-reviewer" {
		return api.Tagged{Body: json.RawMessage(`{"index":[],"tail":null}`)}, nil
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.opened++
	var index []StreamCheckpoint
	for _, b := range d.turns[max(0, len(d.turns)-100):] {
		index = append(index, railRow(b))
	}
	raw, err := json.Marshal(map[string]any{"index": index, "tail": d.tail(),
		"window": map[string]any{"blocks": d.turns[max(0, len(d.turns)-traceWindow):], "total": len(d.turns)}})
	if name := fmt.Sprintf("%x", sha256.Sum256(raw)); name != tag {
		d.sent += len(raw)
		return api.Tagged{Body: raw, Tag: name}, err
	}
	return api.Tagged{Tag: tag, Unchanged: true}, nil
}

func (d *gapSource) StreamBlocks(_ context.Context, _ string, c source.Cursor) (json.RawMessage, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.asked = append(d.asked, c)
	if d.fails > 0 {
		d.fails--
		return nil, errors.New("the line went away")
	}
	at := 0
	if c.After != "" {
		if at = 1 + slices.IndexFunc(d.turns, func(b TraceBlock) bool { return b.ID == c.After }); at == 0 {
			return json.RawMessage(`{"blocks":[],"unknownAfter":true}`), nil
		}
	}
	return json.Marshal(map[string]any{"blocks": d.turns[at:min(len(d.turns), at+c.Limit)], "total": len(d.turns)})
}

func (d *gapSource) reads() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.asked)
}

func (d *gapSource) FollowTail(ctx context.Context, _ string, _ bool, fn func(json.RawMessage)) {
	for {
		select {
		case raw := <-d.tails:
			fn(raw)
		case <-ctx.Done():
			return
		}
	}
}

func gapWorld(t *testing.T, sw *sourceWorld, turns int) *gapSource {
	t.Helper()
	d := &gapSource{Source: sw.s.src, tails: make(chan json.RawMessage)}
	d.add(1, turns)
	sw.s.src = d
	sw.s.openFull("rr-reviewer")
	sw.settle()
	d.look()
	sw.settle()
	d.holds(t, sw)
	return d
}

// holds checks the conversation against the record: every turn on the rail once and in order, the
// newest page held as the record has it.
func (d *gapSource) holds(t *testing.T, sw *sourceWorld) {
	t.Helper()
	d.mu.Lock()
	defer d.mu.Unlock()
	m := sw.s.chat
	for _, want := range d.turns[max(0, len(d.turns)-10):] {
		got := m.loadedAt(want.Ordinal)
		if got == nil || got.ID != want.ID || got.Reply != want.Reply {
			t.Fatalf("T%d is %+v, want %s %q", want.Ordinal, got, want.ID, want.Reply)
		}
	}
	var ids []string
	for _, r := range m.index {
		ids = append(ids, r.Identity)
	}
	var want []string
	for _, b := range d.turns {
		want = append(want, b.ID)
	}
	if !slices.Equal(ids, want[len(want)-min(len(ids), len(want)):]) || len(ids) < min(len(want), 100) {
		t.Fatalf("the rail is %v, want the end of %v", ids, want)
	}
	if last := d.turns[len(d.turns)-1].Ordinal; m.blocks[len(m.blocks)-1].Ordinal != last {
		t.Fatalf("the foot is T%d, want T%d", m.blocks[len(m.blocks)-1].Ordinal, last)
	}
}

// Two turns pass while the line is down: they are there when it is back, in order, once each.
func TestAGapInTheFollowingLosesNoTurn(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		d := gapWorld(t, sw, 5)
		d.add(6, 8)
		d.look()
		sw.settle()
		d.holds(t, sw)
		wantTexts(t, sw.tt, true, "Said 6.", "Said 7.", "Said 8.")
		if len(d.asked) != 1 || d.asked[0] != (source.Cursor{After: "t5", Limit: 2, Light: true}) || d.opened != 1 {
			t.Fatalf("asked %+v and opened %d times, want the two turns alone", d.asked, d.opened)
		}
		// Going on as usual asks nothing.
		d.add(9, 9)
		d.look()
		sw.settle()
		d.holds(t, sw)
		if len(d.asked) != 1 {
			t.Fatalf("the next turn asked %+v", d.asked[1:])
		}
	})
}

func TestAGapIsMended(t *testing.T) {
	world := func(t *testing.T, turns int) (*sourceWorld, *gapSource) {
		sw := newSourceWorld(t, sourcePhone, 420)
		return sw, gapWorld(t, sw, turns)
	}
	working := func(d *gapSource, reply string, final bool) {
		d.mu.Lock()
		last := len(d.turns) - 1
		d.turns = append(slices.Clone(d.turns[:last]), gapTurn(last+1, d.turns[last].ID, reply, final))
		d.mu.Unlock()
	}
	t.Run("a turn whose end was not told is read to its end", func(t *testing.T) {
		sw, d := world(t, 5)
		working(d, "Working on", false)
		d.look()
		sw.settle()
		working(d, "Working on it. All done.", true)
		d.add(6, 6)
		d.look()
		sw.settle()
		d.holds(t, sw)
		if len(d.asked) != 1 || d.asked[0].Limit != 1 {
			t.Fatalf("asked %+v", d.asked)
		}
	})
	t.Run("a read that failed is made again after its rest, with no frame to ask for it", func(t *testing.T) {
		sw, d := world(t, 5)
		d.add(6, 8)
		d.fails = 1
		d.look()
		sw.settle()
		if sw.s.chat.loadedAt(6) != nil {
			t.Fatal("the page did not fail")
		}
		for i := 0; i < 5; i++ {
			d.look()
		}
		sw.settle()
		if d.reads() != 1 {
			t.Fatalf("asked %d times within the rest", d.reads())
		}
		time.Sleep(restFirst)
		sw.settle()
		d.holds(t, sw)
		if m := sw.s.chat; d.reads() != 2 || m.mendRest.fails != 0 {
			t.Fatalf("asked %d times, %d failures remembered", d.reads(), m.mendRest.fails)
		}
	})
	t.Run("a placeholder in view that cannot be read is not asked for at each build", func(t *testing.T) {
		sw, d := world(t, 60)
		m := sw.s.chat
		d.mu.Lock()
		d.fails = 1 << 20
		d.mu.Unlock()
		m.stuck, m.scroll.Y = false, 0
		sw.settle()
		if n := d.reads(); n != 1 {
			t.Fatalf("asked %d times", n)
		}
	})
	t.Run("more turns than a page are opened again", func(t *testing.T) {
		sw, d := world(t, 5)
		d.add(6, 40)
		d.look()
		sw.settle()
		d.holds(t, sw)
		if d.opened != 2 {
			t.Fatalf("opened %d times", d.opened)
		}
	})
	t.Run("more turns than the rail's page leave no hole", func(t *testing.T) {
		sw, d := world(t, 5)
		d.add(6, 200)
		d.look()
		sw.settle()
		d.holds(t, sw)
		if from, _ := sw.s.chat.missing(); from != 0 {
			t.Fatalf("T%d is still missing", from)
		}
	})
	t.Run("a rewind lets go of the turns it took back", func(t *testing.T) {
		sw, d := world(t, 8)
		d.mu.Lock()
		d.turns = d.turns[:5]
		d.mu.Unlock()
		d.look()
		sw.settle()
		d.holds(t, sw)
		wantTexts(t, sw.tt, false, "Said 8.")
	})
	t.Run("a hole the machine cannot fill is asked for once", func(t *testing.T) {
		sw, d := world(t, 5)
		d.mu.Lock()
		d.turns = append(d.turns, gapTurn(9, "t9", "Said 9.", true))
		d.mu.Unlock()
		for i := 0; i < 4; i++ {
			d.look()
			sw.settle()
		}
		if len(d.asked) > 2 || d.opened > 2 {
			t.Fatalf("asked %+v, opened %d times", d.asked, d.opened)
		}
	})
}

func TestARestGrowsAndIsForgotten(t *testing.T) {
	var r readRest
	for i, want := range []time.Duration{1, 2, 4, 8, 16, 30, 30} {
		if got := r.failed(); got != want*time.Second || !r.resting() {
			t.Fatalf("rest %d is %v, want %v s", i+1, got, want)
		}
	}
	if r.answered(); r.resting() || r.failed() != restFirst {
		t.Fatal("an answer did not forget the rests before it")
	}
}
