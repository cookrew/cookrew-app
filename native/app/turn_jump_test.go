package app

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// farTurns is a machine whose conversation is longer than the rail's first page (the deep
// fixture's 120 turns, the rail opened at T21), and whose older pages of the rail fail for as
// long as its line is down.
type farTurns struct {
	source.Source
	deep  deepSource
	mu    sync.Mutex
	down  bool
	pages int // pages of the rail asked for
}

func (d *farTurns) StreamOpen(ctx context.Context, id string) (json.RawMessage, error) {
	if id != "rr-reviewer" {
		return d.Source.StreamOpen(ctx, id)
	}
	return d.deep.StreamOpen(ctx, id)
}

func (d *farTurns) StreamBlocks(ctx context.Context, id string, c source.Cursor) (json.RawMessage, error) {
	if id != "rr-reviewer" {
		return d.Source.StreamBlocks(ctx, id, c)
	}
	return d.deep.StreamBlocks(ctx, id, c)
}

func (d *farTurns) StreamIndex(ctx context.Context, id string, c source.Cursor) (json.RawMessage, error) {
	d.mu.Lock()
	d.pages++
	down := d.down
	d.mu.Unlock()
	if down {
		return nil, errors.New("the line went away")
	}
	return d.deep.StreamIndex(ctx, id, c)
}

func (d *farTurns) FollowTail(ctx context.Context, _ string, _ bool, _ func(json.RawMessage)) {
	<-ctx.Done()
}

func (d *farTurns) line(down bool) {
	d.mu.Lock()
	d.down = down
	d.mu.Unlock()
}

func (d *farTurns) asked() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.pages
}

// farWorld opens the Reviewer at a turn the board's search found, older than the rail holds,
// over a line that is down, and waits for the first page of the rail to fail.
func farWorld(t *testing.T, sw *sourceWorld, turn int) *farTurns {
	t.Helper()
	d := &farTurns{Source: sw.s.src, down: true}
	sw.s.src = d
	sw.s.openAgentAtTurn("rr-reviewer", turn)
	for i := 0; i < 10 && (sw.s.chat == nil || sw.s.chat.pageRest.fails == 0); i++ {
		sw.settle()
	}
	if m := sw.s.chat; m == nil || !m.loaded || m.pageRest.fails == 0 || len(m.index) == 0 || m.index[0].Ordinal <= turn {
		t.Fatalf("the rail's older page did not fail: chat %+v, %d pages asked for", m != nil, d.asked())
	}
	return d
}

// A found turn older than the rail holds is still jumped to when the page that has it failed
// once: the rail rests after a read that failed (chat_rest.go), and the builds of the rest, which
// ask for nothing, are not counted as pages read. Counted, some fifty builds gave the jump up, and
// the transcript stayed at its foot with nothing said.
func TestATurnJumpOutlivesAPageThatFailed(t *testing.T) {
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		began := time.Now()
		d := farWorld(t, sw, 5)
		m := sw.s.chat
		for i := 0; i < 60; i++ {
			sw.tt.Frame() // the line still down
		}
		if took := time.Since(began); took > turnJumpWait/2 {
			t.Skipf("%v to here: this machine is too slow to tell a rest from the wait for a page", took)
		}
		if sw.s.jumps.pending == nil {
			t.Fatalf("the jump was given up after %d pages asked for, the rail resting", d.asked())
		}
		// The pages it counts are the pages asked for.
		for i := 0; i < 10 && m.paging; i++ {
			sw.settle()
		}
		if asked := d.asked(); m.paging || sw.s.jumps.pending == nil || sw.s.jumps.pending.pages != asked {
			t.Fatalf("%d pages asked for (%d failed, reading %v), the jump counts %+v", asked, m.pageRest.fails, m.paging, sw.s.jumps.pending)
		}
		d.line(false)
		m.pageRest.until = time.Now() // the rest is over
		for i := 0; i < 10 && (sw.s.jumps.pending != nil || m.seek != nil || !m.hasActive || m.active != 5); i++ {
			sw.settle()
		}
		if sw.s.jumps.pending != nil || !m.hasActive || m.active != 5 || m.stuck {
			t.Fatalf("the jump did not land on T5: pending %+v, active T%d (%v), at the foot %v", sw.s.jumps.pending, m.active, m.hasActive, m.stuck)
		}
		if sw.s.jumps.flashOrdinal != 5 || sw.s.jumps.flashAgent != "rr-reviewer" {
			t.Fatalf("T5 is not ringed: %+v", sw.s.jumps)
		}
		wantTexts(t, sw.tt, true, "Answer 5.")
	})
}

// A jump whose page does not come is given up after turnJumpWait, and the line answering again
// later does not move the transcript under its reader.
func TestATurnJumpIsGivenUpWhenNoPageComes(t *testing.T) {
	sw := newSourceWorld(t, sourcePhone, 420)
	d := farWorld(t, sw, 5)
	m := sw.s.chat
	if sw.s.jumps.pending == nil {
		t.Fatal("the jump was given up at the first page that failed")
	}
	sw.s.jumps.pending.waited = time.Now().Add(-turnJumpWait)
	sw.tt.Frame()
	if sw.s.jumps.pending != nil {
		t.Fatalf("still waiting after %v with no page: %+v", turnJumpWait, sw.s.jumps.pending)
	}
	d.line(false)
	m.pageRest.until = time.Now() // the rest is over
	for i := 0; i < 3; i++ {
		sw.settle()
	}
	if !m.stuck || m.seek != nil || sw.s.jumps.flashOrdinal != 0 {
		t.Fatalf("the transcript was moved: at its foot %v, seeking %v, T%d ringed", m.stuck, m.seek != nil, sw.s.jumps.flashOrdinal)
	}
	wantTexts(t, sw.tt, true, "Answer 120.")
}

// The wait is for one page: a page that came starts it anew.
func TestATurnJumpWaitsForEachPageAnew(t *testing.T) {
	j := &turnJump{}
	if !j.waits(21) {
		t.Fatal("a jump that has just looked does not wait")
	}
	j.waited = time.Now().Add(-turnJumpWait)
	if j.waits(21) {
		t.Fatalf("still waits after %v with no page", turnJumpWait)
	}
	if !j.waits(1) || j.oldest != 1 {
		t.Fatal("a page that came did not start the wait anew")
	}
}
