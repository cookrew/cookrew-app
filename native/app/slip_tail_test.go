package app

import (
	"context"
	"fmt"
	"math/rand"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The end of a ledger a slip reads (slip_tail.go): which tails are asked for, and that what is
// drawn from them is what the whole ledger draws.

// tailSource is a machine that answers the end of a ledger, and says which tails it was asked for.
type tailSource struct {
	*accountSource
	mu     sync.Mutex
	ledger []source.TurnRecord
	asks   []int // the tail each ask was for; slipTailAll for the whole ledger
}

func (*tailSource) ForkTerminal(context.Context, string, *int) error { return nil }

func (r *tailSource) ListTurns(context.Context, string) ([]source.TurnRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.asks = append(r.asks, slipTailAll)
	return append([]source.TurnRecord(nil), r.ledger...), nil
}

func (r *tailSource) ListTurnTail(_ context.Context, _ string, n int) (source.TurnTail, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.asks = append(r.asks, n)
	from := max(0, len(r.ledger)-n)
	return source.TurnTail{Turns: append([]source.TurnRecord(nil), r.ledger[from:]...), Total: len(r.ledger)}, nil
}

func (r *tailSource) asked() []int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]int(nil), r.asks...)
}

func (r *tailSource) add(recs ...source.TurnRecord) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ledger = append(r.ledger, recs...)
}

// wholeSource is a source with no tails to give: every ask is for the ledger.
type wholeSource struct {
	*accountSource
	mu     sync.Mutex
	ledger []source.TurnRecord
	asks   int
}

func (*wholeSource) ForkTerminal(context.Context, string, *int) error { return nil }

func (r *wholeSource) ListTurns(context.Context, string) ([]source.TurnRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.asks++
	return append([]source.TurnRecord(nil), r.ledger...), nil
}

// tailDesk is a store on a source whose answers land only when the test lets them.
type tailDesk struct {
	t       *testing.T
	s       *Store
	updates chan func()
	landed  int
}

func tailStore(t *testing.T, src source.Source) (*Store, *tailDesk) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	d := &tailDesk{t: t, s: &Store{src: src}, updates: make(chan func(), 256)}
	d.s.ctx = ctx
	d.s.update = func(fn func()) {
		select {
		case d.updates <- fn:
		case <-ctx.Done():
		}
	}
	return d.s, d
}

func (d *tailDesk) land() {
	d.t.Helper()
	select {
	case fn := <-d.updates:
		fn()
		d.landed++
	case <-time.After(testSlow * 10 * time.Second):
		d.t.Fatalf("waiting for answer %d", d.landed+1)
	}
}

// settle lands answers until the tail last asked for id is the one held. An ask for the same
// tail again is not seen by it: landedTo waits for those.
func (d *tailDesk) settle(id string) {
	d.t.Helper()
	for {
		h := d.s.slips.hist[id]
		if h == nil || h.got == h.tail {
			return
		}
		d.land()
	}
}

// landedTo lands answers until n have landed since the store was made.
func (d *tailDesk) landedTo(n int) {
	d.t.Helper()
	for d.landed < n {
		d.land()
	}
}

// ledgerOf is n turns, each a prompt someone sent and its answer, the newest last.
func ledgerOf(n int) []source.TurnRecord {
	out := make([]source.TurnRecord, n)
	for i := range out {
		at := float64(10 * (i + 1))
		out[i] = source.TurnRecord{Index: i + 1, Prompt: fmt.Sprintf("ask %d", i+1), Reply: fmt.Sprintf("answer %d", i+1),
			UUID: fmt.Sprintf("u%d", i+1), StartedAt: at, EndedAt: at + 5, Final: true}
	}
	return out
}

func notices(from, n int) []source.TurnRecord {
	out := make([]source.TurnRecord, n)
	for i := range out {
		at := float64(10 * (from + i))
		out[i] = source.TurnRecord{Index: from + i, Prompt: "<task-notification>\n<status>completed</status>", Reply: fmt.Sprintf("checked %d", i),
			UUID: fmt.Sprintf("n%d", from+i), StartedAt: at, EndedAt: at + 5, Final: true}
	}
	return out
}

// An agent gone offline is asked for its newest turn, and that says whether its reply was read.
func TestAgentAtRestIsAskedForItsNewestTurn(t *testing.T) {
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "rest", Phase: "offline"}
	if s.slipUnreadOffline(a) {
		t.Fatal("unread before its ledger answered")
	}
	desk.settle(a.ID)
	if !s.slipUnreadOffline(a) || !s.slipLive(a) {
		t.Fatal("its unread reply does not keep the slip")
	}
	desk.settle(a.ID)
	if got := src.asked(); !reflect.DeepEqual(got, []int{slipTailRest}) {
		t.Fatalf("asked for tails %v, want the newest turn alone", got)
	}
	if held := s.slips.hist[a.ID].records; len(held) != 1 || held[0].Index != 40 {
		t.Fatalf("holds %d turns", len(held))
	}

	read := 500.0
	src.ledger[39].SeenAt = &read
	b := FleetAgent{ID: "read", Phase: "offline"}
	s.slipUnreadOffline(b)
	desk.settle(b.ID)
	if s.slipUnreadOffline(b) {
		t.Fatal("read, it still stands as a slip")
	}
}

// Its newest turn was stopped before any words: the reply before it is asked for.
func TestAgentAtRestWithNoWordsInItsNewestTurnIsAskedFurtherBack(t *testing.T) {
	ledger := ledgerOf(20)
	ledger = append(ledger, source.TurnRecord{Index: 21, Prompt: "and again", UUID: "u21", StartedAt: 300, EndedAt: 301, Final: true})
	src := &tailSource{accountSource: &accountSource{}, ledger: ledger}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "rest", Phase: "offline"}
	for range 3 {
		s.slipUnreadOffline(a)
		desk.settle(a.ID)
	}
	if !s.slipUnreadOffline(a) {
		t.Fatal("the unread reply before the stopped turn was not found")
	}
	if got := src.asked(); !reflect.DeepEqual(got, []int{slipTailRest, slipTailRound}) {
		t.Fatalf("asked for tails %v", got)
	}
}

// A slip is asked for its round: eight turns of a long ledger, and no more when they hold it.
func TestSlipIsAskedForItsRoundNotItsLedger(t *testing.T) {
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "slip", Phase: "replied"}
	for range 3 {
		s.slipRound(a, "done", TurnView{})
		s.chatUnread(a)
		desk.settle(a.ID)
	}
	if got := src.asked(); !reflect.DeepEqual(got, []int{slipTailRound}) {
		t.Fatalf("asked for tails %v, want eight turns once", got)
	}
	prompts, reply := s.slipRound(a, "done", TurnView{})
	if len(prompts) != 1 || prompts[0].text != "ask 40" || reply != "answer 40" {
		t.Fatalf("the round is %+v, %q", prompts, reply)
	}
}

// A round longer than the tail is asked for further back: thirty-two turns, then the ledger.
func TestSlipWithALongRoundIsAskedFurtherBack(t *testing.T) {
	for _, c := range []struct {
		watch int
		want  []int
	}{
		{5, []int{slipTailRound}},
		{20, []int{slipTailRound, slipTailMore}},
		{50, []int{slipTailRound, slipTailMore, slipTailAll}},
	} {
		ledger := append(ledgerOf(3), notices(4, c.watch)...)
		src := &tailSource{accountSource: &accountSource{}, ledger: ledger}
		s, desk := tailStore(t, src)
		a := FleetAgent{ID: "slip", Phase: "replied"}
		for range 5 {
			s.chatReplies(a, TurnView{})
			desk.settle(a.ID)
		}
		if got := src.asked(); !reflect.DeepEqual(got, c.want) {
			t.Fatalf("%d turns of watching after the round's prompt: asked for tails %v, want %v", c.watch, got, c.want)
		}
		whole := &Store{}
		whole.slips.hist = map[string]*slipHist{a.ID: {at: a.Phase, records: ledger}}
		if got, want := s.chatReplies(a, TurnView{}), whole.chatReplies(a, TurnView{}); !reflect.DeepEqual(got, want) {
			t.Fatalf("%d turns of watching: the replies are %q, the ledger's are %q", c.watch, replyTexts(got), replyTexts(want))
		}
	}
}

// A last turn still open is no answered one: the round just answered reaches back to the turn
// answered before it, and a prompt left unanswered there is still the round's.
func TestAnOpenLastTurnIsNotTakenForAnAnsweredOne(t *testing.T) {
	ledger := ledgerOf(1)
	ledger = append(ledger, source.TurnRecord{Index: 2, Prompt: "and the tests", UUID: "u2", StartedAt: 20, EndedAt: 21, Final: true})
	ledger = append(ledger, source.TurnRecord{Index: 3, Prompt: "ship it", Reply: "shipped", UUID: "u3", StartedAt: 30, EndedAt: 35, Final: true})
	ledger = append(ledger, notices(4, 6)...)
	ledger = append(ledger, source.TurnRecord{Index: 10, Prompt: "one more", Reply: "looking", UUID: "u10", StartedAt: 100, EndedAt: 104})
	started := 500.0
	a := FleetAgent{ID: "x", Phase: "thinking"}
	dress := func(s *Store) {
		s.Activity = map[string]Activity{a.ID: {TerminalID: a.ID, Phase: "thinking", TurnStartedAt: &started}}
	}
	whole := &Store{}
	dress(whole)
	whole.slips.hist = map[string]*slipHist{a.ID: {at: whole.slipAt(a), records: ledger}}
	want, _ := whole.slipRound(a, "working", TurnView{})
	if len(want) != 2 || want[0].text != "and the tests" || want[1].text != "ship it" {
		t.Fatalf("the ledger's round is %+v", want)
	}

	src := &tailSource{accountSource: &accountSource{}, ledger: ledger}
	s, desk := tailStore(t, src)
	dress(s)
	for range 4 {
		s.slipRound(a, "working", TurnView{})
		desk.settle(a.ID)
	}
	if got, _ := s.slipRound(a, "working", TurnView{}); !reflect.DeepEqual(got, want) {
		t.Fatalf("the round from tails %v is %+v, the ledger's is %+v", src.asked(), got, want)
	}
	if got := src.asked(); !reflect.DeepEqual(got, []int{slipTailRound, slipTailMore}) {
		t.Fatalf("asked for tails %v", got)
	}
}

// When its turn moves on the slip reads the same tail again, and what was added is in it.
func TestSlipReadsItsTailAgainWhenItsTurnMovesOn(t *testing.T) {
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "slip", Phase: "thinking"}
	s.slipTurns(a)
	desk.landedTo(1)
	src.add(source.TurnRecord{Index: 41, Prompt: "ask 41", Reply: "answer 41", UUID: "u41", StartedAt: 410, EndedAt: 415, Final: true})
	a.Phase = "replied"
	s.slipTurns(a)
	desk.landedTo(2)
	if got := src.asked(); !reflect.DeepEqual(got, []int{slipTailRound, slipTailRound}) {
		t.Fatalf("asked for tails %v", got)
	}
	if held := s.slipTurns(a); len(held) != slipTailRound || held[len(held)-1].Index != 41 {
		t.Fatalf("holds %d turns", len(held))
	}
}

// An agent at rest that becomes a slip is asked for its round then, once.
func TestAgentAtRestThatBecomesASlipIsAskedForItsRound(t *testing.T) {
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "w", Phase: "offline"}
	s.slipUnreadOffline(a)
	desk.settle(a.ID)
	for range 3 {
		s.slipRound(a, "done", TurnView{})
		s.slipUnreadOffline(a)
		desk.settle(a.ID)
	}
	if got := src.asked(); !reflect.DeepEqual(got, []int{slipTailRest, slipTailRound}) {
		t.Fatalf("asked for tails %v", got)
	}
}

// A source that has no tails to give is asked for the ledger, as before.
func TestSourceWithoutTailsIsAskedForTheLedger(t *testing.T) {
	src := &wholeSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "slip", Phase: "offline"}
	for range 3 {
		s.slipUnreadOffline(a)
		s.slipTurns(a)
		desk.settle(a.ID)
	}
	if held := s.slipTurns(a); len(held) != 40 {
		t.Fatalf("holds %d of 40 turns", len(held))
	}
	if src.asks != 1 {
		t.Fatalf("asked %d times for one ledger", src.asks)
	}
}

// slipTailCovers and slipTailAfter: the rungs, in order, ending at the ledger.
func TestSlipTailRungs(t *testing.T) {
	var rungs []int
	for tail := slipTailRest; ; tail = slipTailAfter(tail) {
		rungs = append(rungs, tail)
		if tail == slipTailAll {
			break
		}
		if len(rungs) > 8 {
			t.Fatalf("the rungs never reach the ledger: %v", rungs)
		}
	}
	if !reflect.DeepEqual(rungs, []int{slipTailRest, slipTailRound, slipTailMore, slipTailAll}) {
		t.Fatalf("rungs %v", rungs)
	}
	for at, have := range rungs {
		for needAt, need := range rungs {
			if got := slipTailCovers(have, need); got != (at >= needAt) {
				t.Fatalf("a tail of %d covers a tail of %d: %v", have, need, got)
			}
		}
	}
}

// drawnFrom is everything the feed reads from an agent's ledger, as words.
func drawnFrom(s *Store, a FleetAgent, status string, turn TurnView) string {
	replies := s.chatReplies(a, turn)
	prompts, reply := s.slipRound(a, status, turn)
	latest := "none"
	if r := s.latestChatReply(a); r != nil {
		latest = fmt.Sprint(r.Index, r.UUID)
	}
	texts := make([]string, 0, len(replies))
	for _, r := range replies {
		texts = append(texts, fmt.Sprintf("%d/%v/%v/%q/%+v", r.turn, r.at, r.from, r.text, r.prompts))
	}
	return fmt.Sprintf("replies %q\nround %+v -> %q\ncurrent %+v\nlatest %s unread %v offline %v live %v at %v",
		texts, prompts, reply, s.chatCurrentPrompts(a, status, turn, replies), latest,
		s.chatUnread(a), s.slipUnreadOffline(a), s.slipLive(a), s.chatAtOf(a))
}

// randomLedger is a ledger of every kind of turn a harness records, in any order.
func randomLedger(r *rand.Rand) []source.TurnRecord {
	n := r.Intn(70)
	out := make([]source.TurnRecord, 0, n)
	seenTo := r.Intn(n + 1)
	if r.Intn(4) == 0 {
		seenTo = n
	}
	at := 100.0
	for i := range n {
		rec := source.TurnRecord{Index: i + 1, StartedAt: at, EndedAt: at + 4, Final: true}
		switch r.Intn(10) {
		case 0, 1, 2, 3:
			rec.Prompt = fmt.Sprintf("ask %d", i)
		case 4, 5, 6, 7:
			rec.Prompt = "<task-notification>\n<summary>a check finished</summary>"
		case 8:
			rec.Prompt = "This session is being continued from a previous conversation that ran out of context."
		}
		if r.Intn(5) != 0 {
			rec.Reply = fmt.Sprintf("answer %d", i)
		}
		if r.Intn(8) != 0 {
			rec.UUID = fmt.Sprintf("u%d", i)
		}
		if r.Intn(12) == 0 {
			rec.EndedAt = 0
		}
		if i < seenTo && r.Intn(10) != 0 {
			seen := at + 5
			rec.SeenAt = &seen
		}
		out = append(out, rec)
		at += float64(5 + r.Intn(20))
	}
	// The newest turn may still be open.
	if n > 0 && r.Intn(3) == 0 {
		out[n-1].Final = false
		if out[n-1].UUID == "" {
			out[n-1].UUID = "open"
		}
	}
	return out
}

// What the feed draws from the tails it asks for is what it draws from the whole ledger: for
// every kind of ledger, in every phase, with a round heard live or rebuilt from the ledger.
func TestWhatIsDrawnFromATailIsWhatTheLedgerDraws(t *testing.T) {
	r := rand.New(rand.NewSource(20261226))
	phases := []string{"idle", "replied", "thinking", "waiting", "offline"}
	statuses := map[string]string{"idle": "idle", "replied": "done", "thinking": "working", "waiting": "waiting", "offline": "offline"}
	asks, wholes, rounds := 0, 0, 5000
	for round := range rounds {
		ledger := randomLedger(r)
		a := FleetAgent{ID: "x", Phase: phases[r.Intn(len(phases))]}
		status := statuses[a.Phase]
		var act *Activity
		if r.Intn(2) == 0 {
			act = &Activity{TerminalID: a.ID, Phase: a.Phase, TurnCount: len(ledger)}
			if len(ledger) > 0 && r.Intn(2) == 0 {
				started := ledger[r.Intn(len(ledger))].StartedAt + float64(r.Intn(3)-1)
				if r.Intn(3) == 0 {
					// The turn in hand began after everything the ledger holds.
					started = ledger[len(ledger)-1].StartedAt + 50
				}
				act.TurnStartedAt = &started
			}
		}
		var heard *slipHeard
		if len(ledger) > 0 && r.Intn(3) == 0 {
			heard = &slipHeard{roundKnown: true, roundStart: ledger[r.Intn(len(ledger))].StartedAt + float64(r.Intn(3)-1)}
			if r.Intn(2) == 0 {
				heard.prompts = []roundPrompt{{text: "heard live", at: heard.roundStart}}
			}
		}
		shown := r.Intn(2) == 0
		dress := func(s *Store) {
			if act != nil {
				s.Activity = map[string]Activity{a.ID: *act}
			}
			if heard != nil {
				copied := *heard
				s.slips.heard = map[string]*slipHeard{a.ID: &copied}
			}
			if shown {
				s.chatShown = map[string]bool{a.ID: true}
			}
		}
		whole := &Store{}
		dress(whole)
		whole.slips.hist = map[string]*slipHist{a.ID: {at: whole.slipAt(a), records: ledger}}
		want := drawnFrom(whole, a, status, TurnView{})

		src := &tailSource{accountSource: &accountSource{}, ledger: ledger}
		s, desk := tailStore(t, src)
		dress(s)
		var got string
		for before := -1; before != len(src.asked()); {
			before = len(src.asked())
			got = drawnFrom(s, a, status, TurnView{})
			desk.settle(a.ID)
		}
		got = drawnFrom(s, a, status, TurnView{})
		if got != want {
			t.Fatalf("round %d, %d turns, %s, tails %v:\nfrom the tails:\n%s\nfrom the ledger:\n%s", round, len(ledger), a.Phase, src.asked(), got, want)
		}
		asked := src.asked()
		asks += len(asked)
		if len(asked) > 0 && asked[len(asked)-1] == slipTailAll {
			wholes++
		}
	}
	t.Logf("%d ledgers: %d asks, %d ledgers asked for whole", rounds, asks, wholes)
	// The tails are worth asking for: most ledgers are never asked for whole.
	if wholes*2 > rounds {
		t.Fatalf("%d of %d ledgers were asked for whole (%d asks)", wholes, rounds, asks)
	}
}

// An agent at rest alone: whether its last reply was read is what the whole ledger says.
func TestWhetherAnAgentAtRestWasReadIsWhatTheLedgerSays(t *testing.T) {
	r := rand.New(rand.NewSource(1226))
	for round := range 400 {
		ledger := randomLedger(r)
		a := FleetAgent{ID: "x", Phase: "offline"}
		whole := &Store{}
		whole.slips.hist = map[string]*slipHist{a.ID: {at: a.Phase, records: ledger}}
		want := whole.slipUnreadOffline(a)

		src := &tailSource{accountSource: &accountSource{}, ledger: ledger}
		s, desk := tailStore(t, src)
		for before := -1; before != len(src.asked()); {
			before = len(src.asked())
			s.slipUnreadOffline(a)
			desk.settle(a.ID)
		}
		if got := s.slipUnreadOffline(a); got != want {
			t.Fatalf("round %d, %d turns, tails %v: unread %v from the tails, %v from the ledger", round, len(ledger), src.asked(), got, want)
		}
	}
}
