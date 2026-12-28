package app

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// pagedTails answers page after page, each when the test lets it, and keeps the tags it was asked with.
type pagedTails struct {
	mu   sync.Mutex
	tags []string
	who  []string                 // whose page each ask was for
	now  source.ValidatedTurnTail // the page as the machine has it
	err  error
	gate chan struct{}
}

func (p *pagedTails) RevalidateTurnTail(_ context.Context, id string, _ int, tag string) (source.ValidatedTurnTail, error) {
	p.mu.Lock()
	p.tags = append(p.tags, tag)
	p.who = append(p.who, id)
	p.mu.Unlock()
	<-p.gate
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.err != nil {
		return source.ValidatedTurnTail{}, p.err
	}
	if tag != "" && tag == p.now.Tag {
		return source.ValidatedTurnTail{Unchanged: true}, nil
	}
	return p.now, nil
}

func (p *pagedTails) WholeTurn(context.Context, string, int) (source.TurnRecord, error) {
	return source.TurnRecord{}, errors.New("not asked here")
}

// askedFor is the tags agent id's page was asked with, in order.
func (p *pagedTails) askedFor(id string) []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	var tags []string
	for i, who := range p.who {
		if who == id {
			tags = append(tags, p.tags[i])
		}
	}
	return tags
}

func (p *pagedTails) asked() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.tags...)
}

func (p *pagedTails) has(tag string, turns ...source.TurnRecord) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.now = source.ValidatedTurnTail{TurnTail: source.TurnTail{Turns: turns, Total: len(turns)}, Tag: tag}
}

type pagedSource struct {
	*tailSource
	*pagedTails
}

// The fleet names an agent and its report follows: its page is asked for once, and again by its tag.
func TestAFirstPageIsAskedForOnce(t *testing.T) {
	for name, moved := range map[string]bool{"nothing moved": false, "its turn moved meanwhile": true} {
		t.Run(name, func(t *testing.T) {
			src := &pagedTails{gate: make(chan struct{}, 8)}
			src.has("one", ledgerOf(3)...)
			s, desk := tailStore(t, pagedSource{&tailSource{accountSource: &accountSource{}}, src})
			a := FleetAgent{ID: "a", Phase: "replied"}
			s.slipTurns(a)
			waitFor(t, func() bool { return len(src.asked()) == 1 })
			started := 40.0
			s.Activity = map[string]Activity{"a": {TerminalID: "a", Phase: "replied", TurnCount: 3, TurnStartedAt: &started}}
			for range 3 {
				if got := s.slipTurns(a); len(got) != 0 {
					t.Fatalf("%d turns before a page came", len(got))
				}
			}
			src.gate <- struct{}{}
			desk.land()
			if got := s.slipTurns(a); len(got) != 3 {
				t.Fatalf("the first page was thrown away: %d turns", len(got))
			}
			if moved {
				src.has("two", ledgerOf(4)...)
			}
			waitFor(t, func() bool { return len(src.asked()) == 2 })
			if got := src.asked(); got[0] != "" || got[1] != "one" {
				t.Fatalf("asked with the tags %q", got)
			}
			src.gate <- struct{}{}
			desk.land()
			want := 3
			if moved {
				want = 4
			}
			if got := s.slipTurns(a); len(got) != want {
				t.Fatalf("%d turns, want %d", len(got), want)
			}
			if got := src.asked(); len(got) != 2 {
				t.Fatalf("asked %d times", len(got))
			}
		})
	}
}

// A first page that failed while its agent moved waits its turn to be asked again like any other.
func TestAFirstPageThatFailedIsNotAskedAtOnceForItsNewTurn(t *testing.T) {
	src := &pagedTails{gate: make(chan struct{}, 8), err: errLine}
	s, desk := tailStore(t, pagedSource{&tailSource{accountSource: &accountSource{}}, src})
	a := FleetAgent{ID: "a", Phase: "thinking"}
	s.slipTurns(a)
	a.Phase = "replied"
	s.slipTurns(a)
	src.gate <- struct{}{}
	desk.land()
	s.slipTurns(a)
	if got := src.asked(); len(got) != 1 || s.slips.hist["a"].fails != 1 {
		t.Fatalf("asked %d times, failed %d", len(got), s.slips.hist["a"].fails)
	}
	// The turn after it asks at once.
	a.Phase = "thinking"
	s.slipTurns(a)
	waitFor(t, func() bool { return len(src.asked()) == 2 })
}

type pagedAnywhere struct {
	failingAnywhere
	*pagedTails
}

func (p pagedAnywhere) RevalidateTurnTail(ctx context.Context, id string, n int, tag string) (source.ValidatedTurnTail, error) {
	if id != "" && p.pagedTails != nil {
		return p.pagedTails.RevalidateTurnTail(ctx, id, n, tag)
	}
	return source.ValidatedTurnTail{}, errLine
}

func (p pagedAnywhere) WholeTurn(ctx context.Context, id string, n int) (source.TurnRecord, error) {
	return p.pagedTails.WholeTurn(ctx, id, n)
}

func TestAFirstPageIsAskedForOnceOnEverySource(t *testing.T) {
	asShipped(t)
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		src := &pagedTails{gate: make(chan struct{}, 64)}
		src.has("one", ledgerOf(3)...)
		a := chatAgentNamed(t, s, "Checker")
		ws := s.openWorkspace()
		for i := range ws.Agents { // the one agent of the feed
			ws.Agents[i].Phase = "idle"
			if ws.Agents[i].ID == a.ID {
				ws.Agents[i].Phase = "replied"
			}
		}
		act := s.Activity[a.ID]
		s.Activity, s.slips.hist, s.slips.heard = nil, nil, nil
		s.slips.jump = a.ID
		s.src = pagedAnywhere{failingAnywhere{remoteLike{&accountSource{fx: loadFixture(t)}}, nil}, src}
		sw.settle()
		cold, own := len(src.asked()), len(src.askedFor(a.ID))
		s.putActivity(act)
		sw.settle()
		if got := src.asked(); cold == 0 || len(got) != cold {
			t.Fatalf("%d asks before its report, %d after", cold, len(got))
		}
		for range 32 {
			src.gate <- struct{}{}
		}
		sw.settle()
		sw.settle()
		if !strings.Contains(strings.Join(tt.Texts(), "\n"), "answer 3") {
			t.Fatalf("the page did not come: %q, %q", src.asked(), tt.Texts())
		}
		// Its own page, that is: an agent of another workspace that waited for those in sight
		// (slip_view.go) asks for its first page after them, and holds no tag yet.
		for _, tag := range src.askedFor(a.ID)[own:] {
			if tag != "one" {
				t.Fatalf("asked without the tag it holds: %q", src.askedFor(a.ID))
			}
		}
	})
}
