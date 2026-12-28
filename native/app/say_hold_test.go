package app

import (
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

const heldReply = "The tests pass on dev. The phone build is still red because of a missing icon. Shall I fix it?"

// phoneWithReply is the chat page on a phone, Checker's reply heldReply in it.
func phoneWithReply(t *testing.T) (*Store, *looseSource, *ui.Tester, func(string, func() bool), FleetAgent) {
	t.Helper()
	s, src, tt, pump, cancel := looseStore(t)
	t.Cleanup(cancel)
	s.p6.faceAt = func() float64 { return 0 }
	tt.SetSize(390, 844)
	tt.SetPreferences(ui.Preferences{Pointer: ui.PointerCoarse, AnyPointer: ui.PointerCoarse, ReduceMotion: true, TextScale: 1})
	a := chatAgentNamed(t, s, "Checker")
	for i := range s.openWorkspace().Agents {
		if x := &s.openWorkspace().Agents[i]; x.ID == a.ID {
			x.Phase = "replied"
		}
	}
	if s.slips.hist == nil {
		s.slips.hist = map[string]*slipHist{}
	}
	s.slips.hist[a.ID] = &slipHist{at: "-", records: []source.TurnRecord{{Prompt: "how is it going", Reply: heldReply, StartedAt: 1, EndedAt: 2, UUID: "u", Final: true}}}
	s.slips.jump = a.ID
	settle(tt)
	settle(tt)
	return s, src, tt, pump, a
}

func holdAt(tt *ui.Tester, x, y float32) {
	tt.FingerDown(x, y)
	tt.Advance(700 * time.Millisecond)
	tt.Frame()
	tt.FingerUp(x, y)
	settle(tt)
}

func tapOn(t *testing.T, tt *ui.Tester, label string) {
	t.Helper()
	r, ok := tt.Find(label)
	for _, n := range tt.AccessAll() {
		if n.Name == label && n.Bounds.H == sayMenuH {
			r = n.Bounds // the held menu's own, not the block's under it
		}
	}
	if !ok || r.H <= 0 {
		t.Fatalf("no %q to tap: %q", label, tt.Texts())
	}
	tt.FingerDown(r.X+r.W/2, r.Y+r.H/2)
	tt.FingerUp(r.X+r.W/2, r.Y+r.H/2)
	settle(tt)
}

// holdReply holds the second line of heldReply's bubble, which is in its middle sentence.
func holdReply(t *testing.T, tt *ui.Tester) {
	t.Helper()
	r, ok := tt.Find(heldReply)
	if !ok || r.H <= 0 {
		t.Fatalf("no reply in sight: %q", tt.Texts())
	}
	holdAt(tt, r.X+40, r.Y+r.H/2)
}

const heldSentence = "The phone build is still red because of a missing icon."

// Owner 12-23: 手机上点按体验优化，复制，长按回复某句.
// The default look holds a sentence too, on its own mark (say-sorbet.png).
func TestHeldSentenceReadsInSorbet(t *testing.T) {
	sorbetOn(t)
	s, _, tt, _, _ := phoneWithReply(t)
	holdReply(t, tt)
	shot(t, tt, "say-sorbet.png")
	if s.sayHold == nil || s.sayHold.said != heldSentence {
		t.Fatalf("held %+v", s.sayHold)
	}
}

func TestHoldASentenceCopiesIt(t *testing.T) {
	s, _, tt, _, _ := phoneWithReply(t)
	holdReply(t, tt)
	shot(t, tt, "say-menu.png")
	if s.sayHold == nil || s.sayHold.said != heldSentence {
		t.Fatalf("held %+v", s.sayHold)
	}
	for _, w := range []string{"Reply", "Forward", "Copy", "Copy all"} {
		if r, ok := tt.Find(w); !ok || r.X < 0 || r.X+r.W > 390 || r.Y < 0 {
			t.Fatalf("%s is not in sight: %+v %v", w, r, ok)
		}
	}
	tapOn(t, tt, "Copy")
	if got := tt.Clipboard(); got != heldSentence {
		t.Fatalf("copied %q", got)
	}
	if !hasLabel(tt, "Copied") {
		t.Fatal("nothing says it was copied")
	}
	time.Sleep(sayCopiedFor + 50*time.Millisecond)
	settle(tt)
	if s.sayHold != nil {
		t.Fatal("the menu stays after Copied")
	}
	holdReply(t, tt)
	tapOn(t, tt, "Copy all")
	if got := tt.Clipboard(); got != heldReply {
		t.Fatalf("copied %q", got)
	}
}

// A tap outside the menu puts it away and presses nothing under it.
func TestHoldMenuGoesOnATapOutside(t *testing.T) {
	s, _, tt, _, _ := phoneWithReply(t)
	holdReply(t, tt)
	menu, ok := tt.Find("What was said")
	if s.sayHold == nil || !ok {
		t.Fatal("no menu")
	}
	// A block's own Reply, in sight and clear of the menu.
	var under ui.Rect
	for _, n := range tt.AccessAll() {
		b := n.Bounds
		if n.Name == "Reply" && b.Y > 60 && b.Y+b.H < 760 && (b.Y+b.H < menu.Y || b.Y > menu.Y+menu.H) {
			under = b
		}
	}
	if under.H <= 0 {
		t.Fatalf("no Reply clear of the menu %+v", menu)
	}
	x, y := under.X+under.W/2, under.Y+under.H/2
	tap := func() {
		tt.FingerDown(x, y)
		tt.FingerUp(x, y)
		settle(tt)
	}
	tap()
	if s.sayHold != nil || s.full != "" {
		t.Fatalf("held %+v, full %q", s.sayHold, s.full)
	}
	// With the menu gone the same tap is the button's.
	if tap(); s.full == "" {
		t.Fatal("the tap under the menu was on nothing: the check above proves nothing")
	}
}

func TestHoldReplyQuotesTheSentence(t *testing.T) {
	s, _, tt, pump, a := phoneWithReply(t)
	holdReply(t, tt)
	tapOn(t, tt, "Reply")
	settle(tt)
	if s.full != a.ID || !hasLabel(tt, "Replying to: "+heldSentence) {
		t.Fatalf("full %q, quotes %v: %q", s.full, s.quotes, tt.Texts())
	}
	tt.Type("add it")
	atRest(t, s, tt)
	for range 40 {
		tt.Advance(16 * time.Millisecond)
		tt.Frame()
	}
	shot(t, tt, "say-quote.png")
	if to, _ := s.promptTo(); to != a.ID {
		t.Fatalf("the box speaks to %q", to)
	}
	s.promptSubmit(a.ID, s.promptRows())
	if got, want := s.sent[a.ID].text, "Re: “"+heldSentence+"” — add it"; got != want {
		t.Fatalf("sent %q, want %q", got, want)
	}
	if s.quotes[a.ID] != "" {
		t.Fatal("the quote stays after the send")
	}
	_ = pump
}

// In an agent's full view its Markdown is held the same way.
func TestHoldASentenceInFullView(t *testing.T) {
	s, _, tt, pump, a := phoneWithReply(t)
	s.openFull(a.ID)
	pump("the record", func() bool { settle(tt); return len(s.chatOf(a.ID).blocks) > 0 })
	m := s.chatOf(a.ID)
	m.blocks[len(m.blocks)-1].Reply = "# Done\n\nFixed **two** things. The [log](https://x.dev) is `clean.log` now.\n\n- one more thing. And this.\n\n```\nnpm test\nnpm start\n```"
	settle(tt)
	settle(tt)
	shot(t, tt, "say-full-before.png")
	var r ui.Rect
	for _, w := range []string{"npm test\nnpm start"} {
		var ok bool
		if r, ok = tt.Find(w); !ok || r.H <= 0 {
			t.Fatalf("no code block: %q", tt.Texts())
		}
	}
	holdAt(tt, r.X+10, r.Y+r.H/2)
	if s.sayHold == nil || s.sayHold.said != "npm test\nnpm start" {
		t.Fatalf("held in code: %+v", s.sayHold)
	}
	s.sayHold = nil
	settle(tt)
	holdAt(tt, r.X+30, r.Y-28) // the list item over it
	shot(t, tt, "say-full.png")
	if s.sayHold == nil || s.sayHold.said != "one more thing." {
		t.Fatalf("held in the list: %+v", s.sayHold)
	}
}

// Owner 12-23: 把某一批forward给另一个workspace.
func TestForwardABatchToAnotherWorkspace(t *testing.T) {
	s, src, tt, pump, a := phoneWithReply(t)
	places := s.forwardPlaces()
	if len(places) == 0 {
		t.Fatal("the fixture has one workspace")
	}
	holdReply(t, tt)
	tapOn(t, tt, "Forward")
	if s.forward == nil || len(s.forward.items) != 1 {
		t.Fatalf("batch %+v", s.forward)
	}
	tapOn(t, tt, "how is it going") // the prompt over it joins
	shot(t, tt, "say-forward.png")
	if len(s.forward.items) != 2 || s.full != "" {
		t.Fatalf("batch %+v, full %q", s.forward, s.full)
	}
	tapOn(t, tt, "how is it going")
	if len(s.forward.items) != 1 {
		t.Fatalf("a second tap left it in: %+v", s.forward)
	}
	tapOn(t, tt, "how is it going")
	tapOn(t, tt, "Forward to…")
	shot(t, tt, "say-forward-sheet.png")
	tapOn(t, tt, "Forward to "+places[0].Name)
	pump("the forward", func() bool { return s.forward == nil })
	src.mu.Lock()
	defer src.mu.Unlock()
	want := [][2]string{{places[0].ID, a.Name + " said: " + heldSentence}, {places[0].ID, "how is it going"}}
	if len(src.added) != 2 || src.added[0] != want[0] || src.added[1] != want[1] {
		t.Fatalf("forwarded %q, want %q", src.added, want)
	}
	if s.pr.toast == nil || !strings.Contains(s.pr.toast.words, "2 messages") {
		t.Fatalf("toast %+v", s.pr.toast)
	}
}
