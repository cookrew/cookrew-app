package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

type olderTailSource struct{ taggedTailSource }

func (s olderTailSource) OlderTurnPage(ctx context.Context, id string, n, before int) (source.TurnTail, error) {
	return s.remote.OlderTurnPage(ctx, id, n, before)
}

// A long round can extend past the tail of 32, but a remote feed needs only
// the two preceding answers, not the older ledger or a second copy of the tail.
func TestSlipWalksOlderPagesWithoutReadingTheWholeLedger(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		name := "cursor supported"
		if legacy {
			name = "cursor ignored"
		}
		t.Run(name, func(t *testing.T) { checkOlderSlipPages(t, legacy) })
	}
}

func checkOlderSlipPages(t *testing.T, legacy bool) {
	t.Helper()
	ledger := append(ledgerOf(40), notices(41, 34)...)
	type ask struct{ limit, before, prompt string }
	asks := make(chan ask, 20)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		asks <- ask{q.Get("limit"), q.Get("beforeIndex"), q.Get("promptMax")}
		n, _ := strconv.Atoi(q.Get("limit"))
		if n < 1 {
			http.Error(w, "whole ledger not expected", 400)
			return
		}
		end := len(ledger)
		if before, err := strconv.Atoi(q.Get("beforeIndex")); err == nil && !legacy {
			end = sort.Search(len(ledger), func(i int) bool { return ledger[i].Index >= before })
		}
		start := max(0, end-n)
		_ = json.NewEncoder(w).Encode(source.TurnTail{Turns: ledger[start:end], Offset: start, Total: len(ledger)})
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	src := olderTailSource{taggedTailSource{&tailSource{accountSource: &accountSource{}, ledger: ledger}, &source.Remote{API: client}}}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "a", Phase: "replied"}
	if legacy {
		for _, want := range []ask{{"8", "", "1500"}, {"8", "67", "1500"}, {"32", "", "1500"}} {
			s.slipTurns(a)
			desk.land()
			if got := <-asks; got != want {
				t.Fatalf("want %+v, got %+v", want, got)
			}
		}
		s.slipTurns(a)
		desk.land()
		if !reflect.DeepEqual(s.slipTurns(a), ledger) || !reflect.DeepEqual(src.asked(), []int{slipTailAll}) {
			t.Fatal("the old daemon lost turns when it ignored the cursor")
		}
		return
	}
	for i, before := range []string{"", "67", "59", "51", "43"} {
		s.slipTurns(a)
		desk.land()
		if got := <-asks; got != (ask{"8", before, "1500"}) {
			t.Fatalf("ask %d: %+v", i, got)
		}
	}
	got := s.slipTurns(a)
	if !reflect.DeepEqual(got, ledger[len(ledger)-40:]) || len(src.asked()) != 0 {
		t.Fatal("the feed did not hold just the necessary pages")
	}
	a.Phase = "thinking"
	s.slipTurns(a)
	desk.land()
	if got := <-asks; got.before != "" || got.limit != "40" {
		t.Fatalf("a turn that moved did not read what is held from the newest: %+v", got)
	}
	if got := s.slipTurns(a); !reflect.DeepEqual(got, ledger[len(ledger)-40:]) {
		t.Fatalf("the earlier replies left the feed as the turn moved: %d turns", len(got))
	}
}

// pageDesk is a remote whose newest and older pages answer as the test says.
type pageDesk struct {
	*failingTails
	newest func(ctx context.Context, n int) (source.ValidatedTurnTail, error)
	older  func(ctx context.Context, n, before int) (source.TurnTail, error)
}

func (p *pageDesk) RevalidateTurnTail(ctx context.Context, _ string, n int, _ string) (source.ValidatedTurnTail, error) {
	return p.newest(ctx, n)
}

func (p *pageDesk) OlderTurnPage(ctx context.Context, _ string, n, before int) (source.TurnTail, error) {
	return p.older(ctx, n, before)
}

type pageDeskSource struct {
	*tailSource
	*pageDesk
}

func (s pageDeskSource) WholeTurn(ctx context.Context, id string, i int) (source.TurnRecord, error) {
	return s.failingTails.WholeTurn(ctx, id, i)
}

func newestOf(ledger []source.TurnRecord, n int) source.ValidatedTurnTail {
	from := max(0, len(ledger)-n)
	return source.ValidatedTurnTail{TurnTail: source.TurnTail{Turns: ledger[from:], Total: len(ledger), Offset: from}}
}

func olderOf(ledger []source.TurnRecord, n, before int) source.TurnTail {
	from := max(0, before-1-n)
	return source.TurnTail{Turns: ledger[from : before-1], Total: len(ledger), Offset: from}
}

// Older pages belong to the newest page they were read after: one refused is not walked back from.
func TestARefusedNewestPageIsNotWalkedBackFrom(t *testing.T) {
	ledger := append(ledgerOf(20), notices(21, 12)...)
	refuse, older := false, 0
	p := &pageDesk{newest: func(_ context.Context, n int) (source.ValidatedTurnTail, error) {
		if refuse {
			return source.ValidatedTurnTail{}, &api.HTTPError{Status: 404}
		}
		return newestOf(ledger, n), nil
	}, older: func(_ context.Context, n, before int) (source.TurnTail, error) {
		older++
		return olderOf(ledger, n, before), nil
	}}
	s, desk := tailStore(t, pageDeskSource{&tailSource{accountSource: &accountSource{}}, p})
	a := FleetAgent{ID: "a", Phase: "replied"}
	s.slipTurns(a)
	desk.land() // the newest eight, all of them notices
	refuse, a.Phase = true, "thinking"
	s.slipTurns(a)
	desk.land()
	for range 3 {
		s.slipTurns(a)
	}
	if len(desk.updates) != 0 || older != 0 || s.slips.hist["a"].asking {
		t.Fatalf("%d older pages asked after a refusal", older)
	}
}

// An ask again that its agent's turn overtook ends, and leaves the feed's one turn to the others.
func TestAnOvertakenAskAgainFreesTheOthers(t *testing.T) {
	ledger := append(ledgerOf(20), notices(21, 12)...)
	fail, ended := true, make(chan struct{})
	p := &pageDesk{newest: func(_ context.Context, n int) (source.ValidatedTurnTail, error) { return newestOf(ledger, n), nil }}
	p.older = func(ctx context.Context, n, before int) (source.TurnTail, error) {
		if fail {
			fail = false
			return source.TurnTail{}, errLine
		}
		<-ctx.Done() // the ask again never answers
		close(ended)
		return source.TurnTail{}, ctx.Err()
	}
	s, desk := tailStore(t, pageDeskSource{&tailSource{accountSource: &accountSource{}}, p})
	a := FleetAgent{ID: "a", Phase: "replied"}
	s.slipTurns(a)
	desk.land()
	s.slipTurns(a)
	desk.land() // the older page failed
	for s.slips.again.out == nil {
		s.slips.again.due = time.Time{}
		s.slipTurns(a)
		if s.slips.again.out == nil {
			desk.land()
		}
	}
	a.Phase = "thinking"
	s.slipTurns(a)
	if s.slips.again.out != nil {
		t.Fatal("the overtaken ask keeps every other page waiting")
	}
	select {
	case <-ended:
	case <-time.After(testSlow * 5 * time.Second):
		t.Fatal("the overtaken ask still holds the line")
	}
}

type pagesAnywhere struct {
	failingAnywhere
	*pageDesk
}

func (p pagesAnywhere) RevalidateTurnTail(ctx context.Context, id string, n int, tag string) (source.ValidatedTurnTail, error) {
	return p.pageDesk.RevalidateTurnTail(ctx, id, n, tag)
}

func (p pagesAnywhere) WholeTurn(ctx context.Context, id string, i int) (source.TurnRecord, error) {
	return p.pageDesk.WholeTurn(ctx, id, i)
}

// On every way in: a round whose reply stands further back than the newest page is drawn from older pages.
func TestALongRoundIsDrawnFromOlderPagesOnEverySource(t *testing.T) {
	asShipped(t)
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		ledger := append(ledgerOf(20), notices(21, 12)...)
		ledger[19].Reply = "the reply before all the watching"
		p := &pageDesk{newest: func(_ context.Context, n int) (source.ValidatedTurnTail, error) { return newestOf(ledger, n), nil },
			older: func(_ context.Context, n, before int) (source.TurnTail, error) {
				return olderOf(ledger, n, before), nil
			}}
		s := sw.s
		s.src = pagesAnywhere{failingAnywhere{remoteLike{&accountSource{fx: loadFixture(t)}}, nil}, p}
		a := chatAgentNamed(t, s, "Checker")
		for i := range s.openWorkspace().Agents {
			if x := &s.openWorkspace().Agents[i]; x.ID == a.ID {
				x.Phase = "replied"
			}
		}
		s.slips.hist, s.slips.heard = nil, nil
		s.slips.jump = a.ID
		// Each reply of the round is a message of its own, and those out of sight are not built:
		// the feed is read from its top to its end.
		for range 20 {
			sw.settle()
			for y := float32(0); ; y += 300 {
				s.chatScroll.Y = y
				sw.settle()
				if strings.Contains(strings.Join(sw.tt.Texts(), "\n"), "the reply before all the watching") {
					return
				}
				if y > s.chatScroll.MaxY {
					break
				}
			}
		}
		t.Fatalf("the round's reply did not come: %q", sw.tt.Texts())
	})
}
