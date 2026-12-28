package app

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// cutVector is a prompt and what the machine says of it cut: tests/turn-prompt-cut.test.ts makes the same.
type cutVector struct {
	Whole string          `json:"whole"`
	Cut   string          `json:"cut"`
	Said  *source.TextCut `json:"promptCut"`
}

func cutVectorOf(t *testing.T) cutVector {
	t.Helper()
	raw, err := os.ReadFile("../../tests/fixtures/turn-prompt-cut.json")
	if err != nil {
		t.Fatal(err)
	}
	var v cutVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

// wholeTurns answers a turn's whole words when the test lets it.
type wholeTurns struct {
	mu    sync.Mutex
	asks  int
	fail  bool
	whole string
	gate  chan struct{}
}

func (w *wholeTurns) RevalidateTurnTail(context.Context, string, int, string) (source.ValidatedTurnTail, error) {
	return source.ValidatedTurnTail{}, errors.New("the page is given")
}

func (w *wholeTurns) WholeTurn(_ context.Context, _ string, index int) (source.TurnRecord, error) {
	w.mu.Lock()
	w.asks++
	w.mu.Unlock()
	<-w.gate
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.fail {
		return source.TurnRecord{}, errors.New("the line went")
	}
	return source.TurnRecord{Index: index, Prompt: w.whole}, nil
}

func (w *wholeTurns) asked() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.asks
}

type cutLoose struct {
	*looseSource
	*wholeTurns
}

// phoneWithCutPrompt is phoneWithReply with the reply's prompt cut by its machine.
func phoneWithCutPrompt(t *testing.T) (*Store, *looseSource, *ui.Tester, func(string, func() bool), FleetAgent, cutVector, *wholeTurns) {
	t.Helper()
	s, src, tt, pump, a := phoneWithReply(t)
	v := cutVectorOf(t)
	w := &wholeTurns{whole: v.Whole, gate: make(chan struct{}, 8)}
	s.src = cutLoose{src, w}
	s.slips.hist[a.ID].records = []source.TurnRecord{{Index: 7, Prompt: v.Cut, PromptCut: v.Said, Reply: heldReply, StartedAt: 1, EndedAt: 2, UUID: "u", Final: true}}
	settle(tt)
	settle(tt)
	return s, src, tt, pump, a, v, w
}

func flat(whole string) string { return strings.TrimSpace(strings.ReplaceAll(whole, "\r\n", "\n")) }

func shows(tt *ui.Tester, words string) bool {
	for _, x := range tt.Texts() {
		if flat(x) == flat(words) {
			return true
		}
	}
	return false
}

func TestACutPromptIsReadWholeWhenOpened(t *testing.T) {
	s, _, tt, pump, a, v, w := phoneWithCutPrompt(t)
	if !tt.HasText("Show all") || w.asked() != 0 {
		t.Fatalf("folded: %d asks, %q", w.asked(), tt.Texts())
	}
	shot(t, tt, "cut-folded.png")
	must(t, tt.Click("Prompt from You"))
	settle(tt)
	settle(tt)
	if !tt.HasText("Reading the rest…") || w.asked() != 1 {
		t.Fatalf("opened: %d asks, %q", w.asked(), tt.Texts())
	}
	w.fail = true
	w.gate <- struct{}{}
	const again = "The rest could not be read. Press to read it again."
	pump("the failure", func() bool { settle(tt); return tt.HasText(again) })
	if w.asked() != 1 {
		t.Fatalf("a failed read asked again by itself: %d", w.asked())
	}
	shot(t, tt, "cut-failed.png")
	w.fail = false
	must(t, tt.Click(again))
	w.gate <- struct{}{}
	pump("the whole prompt", func() bool { settle(tt); return shows(tt, v.Whole) })
	if !tt.HasText("Show less") || tt.HasText("Reading the rest…") || w.asked() != 2 {
		t.Fatalf("whole: %d asks, %q", w.asked(), tt.Texts())
	}
	shot(t, tt, "cut-open.png")
	// The next page has it cut again: it is known now.
	h := s.slips.hist[a.ID]
	before := h.records
	h.records, h.landed = []source.TurnRecord{{Index: 7, Prompt: v.Cut, PromptCut: v.Said, Reply: heldReply, StartedAt: 1, EndedAt: 2, UUID: "u", Final: true}}, h.landed+1
	s.slipKnown(a.ID, h, before)
	settle(tt)
	if !shows(tt, v.Whole) || !tt.HasText("Show less") || w.asked() != 2 {
		t.Fatalf("after the next page: %d asks, %q", w.asked(), tt.Texts())
	}
}

func holdPrompt(t *testing.T, tt *ui.Tester, words string) {
	t.Helper()
	for _, n := range tt.AccessAll() {
		if flat(n.Name) == flat(words) && n.Bounds.H > 0 {
			holdAt(tt, n.Bounds.X+30, n.Bounds.Y+10)
			return
		}
	}
	t.Fatalf("no prompt in sight: %q", tt.Texts())
}

func TestCopyAllOfACutPromptWaitsForAllOfIt(t *testing.T) {
	s, _, tt, pump, _, v, w := phoneWithCutPrompt(t)
	holdPrompt(t, tt, v.Cut)
	if s.sayHold == nil || s.sayHold.partial || !tt.HasText("Reading…") || tt.HasText("Copy all") || w.asked() != 1 {
		t.Fatalf("held %+v, %d asks, %q", s.sayHold, w.asked(), tt.Texts())
	}
	shot(t, tt, "cut-held.png")
	first := s.sayHold.said
	w.gate <- struct{}{}
	pump("the whole prompt", func() bool { settle(tt); return tt.HasText("Copy all") })
	if s.sayHold.said != first {
		t.Fatalf("the sentence moved: %q, was %q", s.sayHold.said, first)
	}
	tapOn(t, tt, "Copy all")
	if got := tt.Clipboard(); flat(got) != flat(v.Whole) {
		t.Fatalf("copied %d of %d characters", len(got), len(v.Whole))
	}
}

// The sentence that runs into the cut is quoted whole or not at all.
func TestASentenceThatRunsPastTheCutWaits(t *testing.T) {
	cut := strings.TrimSpace(strings.Repeat("no end to it ", 130))
	whole := cut + " and here it ends. Another."
	h := &sayHold{said: cut, all: cut, partial: true, at: 5, rest: &saidRest{read: func(then func(string)) { then(whole) }}}
	(&Store{}).sayRest(h)
	if want := cut + " and here it ends."; h.said != want || h.partial || h.rest != nil || h.all != whole {
		t.Fatalf("said %q", h.said)
	}
}

func TestACutPromptIsForwardedWhole(t *testing.T) {
	s, _, tt, pump, _, v, w := phoneWithCutPrompt(t)
	if len(s.forwardPlaces()) == 0 {
		t.Fatal("the fixture has one workspace")
	}
	holdReply(t, tt)
	tapOn(t, tt, "Forward")
	tapPrompt := func() {
		for _, n := range tt.AccessAll() {
			if (flat(n.Name) == flat(v.Cut) || flat(n.Name) == flat(v.Whole)) && n.Bounds.H > 0 {
				tt.FingerDown(n.Bounds.X+30, n.Bounds.Y+10)
				tt.FingerUp(n.Bounds.X+30, n.Bounds.Y+10)
				settle(tt)
				return
			}
		}
		t.Fatalf("no prompt to tap: %q", tt.Texts())
	}
	tapPrompt()
	if len(s.forward.items) != 1 || w.asked() != 1 {
		t.Fatalf("before the words came: %d in the batch, %d asks", len(s.forward.items), w.asked())
	}
	shot(t, tt, "cut-forward.png")
	w.gate <- struct{}{}
	pump("the whole prompt", func() bool { settle(tt); return len(s.forward.items) == 2 })
	if got := s.forward.items[1].text; flat(got) != flat(v.Whole) {
		t.Fatalf("forwards %d of %d characters", len(got), len(v.Whole))
	}
	tapPrompt()
	if len(s.forward.items) != 1 {
		t.Fatalf("a second tap left it in: %d", len(s.forward.items))
	}
}

// What this app has of a prompt is not asked for: the turn seen open, a handover, a prompt heard live.
func TestAKnownPromptIsPutBackWhole(t *testing.T) {
	v := cutVectorOf(t)
	lines := strings.SplitN(flat(v.Whole), "\n", 2)
	cut := []source.TurnRecord{{Index: 1, Prompt: v.Cut, PromptCut: v.Said, Reply: "done", UUID: "u", Final: true, StartedAt: 10, EndedAt: 20}}
	for name, c := range map[string]struct {
		know    func(s *Store)
		before  []source.TurnRecord
		bubbles int
	}{
		"the page before": {func(*Store) {}, []source.TurnRecord{{Index: 1, Prompt: v.Whole, UUID: "u"}}, 1},
		"heard": {func(s *Store) {
			s.slips.heard = map[string]*slipHeard{"a": {prompts: []roundPrompt{{text: v.Whole, at: 10}}}}
		}, nil, 1},
		"a handover": {func(s *Store) {
			s.loose.taken = []source.LooseTake{{TerminalID: "a", At: 9, Texts: lines}}
		}, nil, 2},
	} {
		t.Run(name, func(t *testing.T) {
			s := &Store{}
			c.know(s)
			h := &slipHist{records: cut, landed: 1}
			s.slipKnown("a", h, c.before)
			if h.records[0].PromptCut != nil || flat(h.records[0].Prompt) != flat(v.Whole) {
				t.Fatalf("still cut: %d characters", len(h.records[0].Prompt))
			}
			if cut[0].PromptCut == nil {
				t.Fatal("the page it came in was written over")
			}
			if got := s.chatReplyPrompt(FleetAgent{ID: "a"}, recordPrompt(h.records[0])); len(got) != c.bubbles {
				t.Fatalf("%d bubbles, want %d", len(got), c.bubbles)
			}
		})
	}
	// Other words are not taken for it.
	s := &Store{}
	h := &slipHist{records: cut, landed: 1}
	s.slipKnown("a", h, []source.TurnRecord{{Prompt: v.Whole + "!"}})
	if h.records[0].PromptCut == nil {
		t.Fatal("another prompt was put in its place")
	}
}

type cutAnywhere struct {
	source.Source
	*wholeTurns
}

func TestACutPromptOpensWholeOnEverySource(t *testing.T) {
	asShipped(t)
	v := cutVectorOf(t)
	for _, width := range []int{390, firstWindowW} {
		onEverySource(t, width, func(t *testing.T, sw *sourceWorld) {
			s, tt := sw.s, sw.tt
			w := &wholeTurns{whole: v.Whole, gate: make(chan struct{}, 8)}
			w.gate <- struct{}{}
			s.src = cutAnywhere{s.src, w}
			a := chatAgentNamed(t, s, "Checker")
			now := nowMs() // said last: its prompt is the feed's last
			for i := range s.openWorkspace().Agents {
				if x := &s.openWorkspace().Agents[i]; x.ID == a.ID {
					x.Phase = "replied"
				}
			}
			s.slips.hist = map[string]*slipHist{a.ID: {at: "-", records: []source.TurnRecord{{Index: 7, Prompt: v.Cut, PromptCut: v.Said, Reply: heldReply, StartedAt: now - 2000, EndedAt: now - 1000, UUID: "u", Final: true}}}}
			s.slips.jump = a.ID
			sw.settle()
			sw.settle()
			label := ""
			for _, n := range tt.AccessAll() {
				if strings.HasPrefix(n.Name, "Prompt from ") {
					label = n.Name
				}
			}
			if label == "" || !tt.HasText("Show all") {
				t.Fatalf("no folded prompt: %q", tt.Texts())
			}
			// The jump stands on the agent's last message, its reply: the prompt it answers is over it.
			if r, ok := tt.Find(label); ok && r.Y < 120 {
				s.chatScroll.Y = max(0, s.chatScroll.Y+r.Y-120)
				sw.settle()
			}
			must(t, tt.Click(label))
			sw.settle()
			sw.settle()
			if !shows(tt, v.Whole) || !tt.HasText("Show less") || w.asked() != 1 {
				t.Fatalf("%d asks, %q", w.asked(), tt.Texts())
			}
		})
	}
}
