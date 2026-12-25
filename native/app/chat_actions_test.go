package app

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// noUndo makes Got it send its read at once, for tests about the read itself.
func noUndo(t *testing.T) {
	t.Helper()
	was := chatUndoFor
	chatUndoFor = 0
	t.Cleanup(func() { chatUndoFor = was })
}

// gotItStore is the deep fixture on the Agents chat page with Checker's reply unread; its reads
// are told on the channel.
func gotItStore(t *testing.T) (*Store, *ui.Tester, FleetAgent, chan string, func(string, func() bool), func()) {
	t.Helper()
	reads := make(chan string, 4)
	s, _, pump, cancel := deepStoreAs(t, func(deep *deepSource) source.Source { return &chatReadSource{deepSource: deep, reads: reads} })
	pump("the activities", func() bool { return len(s.Activity) > 0 })
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 960) // the last turn's keys stand in view under its card
	atRest(t, s, tt)
	a := chatAgentNamed(t, s, "Checker")
	if !s.chatUnread(a) || !tt.HasText("Got it") || !tt.HasText("Reply") {
		cancel()
		t.Fatalf("Checker's reply is not in the feed with its acts: %q", tt.Texts())
	}
	return s, tt, a, reads, pump, cancel
}

// Owner 12-18 L271: Got it folds the block to one line with Undo, and sends nothing until the
// Undo has stood its time; Undo brings the block back as it was.
func TestGotItFoldsToUndoBeforeTheRead(t *testing.T) {
	s, tt, a, reads, pump, cancel := gotItStore(t)
	defer cancel()
	shelfShot(tt, "acts-desk.png")
	must(t, tt.Click("Got it"))
	settle(tt)
	shelfShot(tt, "acts-undo.png")
	if !tt.HasText("Cleared Checker") || !tt.HasText("Undo") || tt.HasText("Got it") {
		t.Fatalf("Got it did not fold the block to its Undo: %q", tt.Texts())
	}
	if !s.chatUnread(a) {
		t.Fatal("Got it read the reply before its Undo ran out")
	}
	must(t, tt.Click("Undo"))
	settle(tt)
	if tt.HasText("Cleared Checker") || !tt.HasText("Got it") {
		t.Fatalf("Undo did not bring the block back: %q", tt.Texts())
	}
	select {
	case id := <-reads:
		t.Fatalf("an undone Got it still read %s", id)
	default:
	}
	// Pressed again and left alone, the read goes when the Undo's time is up.
	must(t, tt.Click("Got it"))
	settle(tt)
	s.chatClearDue(a.ID, s.chatClearing[a.ID])
	pump("the read", func() bool { return !s.chatUnread(a) })
	settle(tt)
	if tt.HasText("Cleared Checker") || tt.HasText("Got it") {
		t.Fatalf("a read block stayed in the feed: %q", tt.Texts())
	}
	select {
	case id := <-reads:
		if id != a.ID {
			t.Fatalf("read %s instead of %s", id, a.ID)
		}
	case <-time.After(testSlow * 2 * time.Second):
		t.Fatal("the Mac was never told")
	}
}

// A newer reply landing while the Undo stands is not read with the one Got it cleared.
func TestGotItKeepsANewerReply(t *testing.T) {
	s, tt, a, _, _, cancel := gotItStore(t)
	defer cancel()
	must(t, tt.Click("Got it"))
	mark := s.chatClearing[a.ID]
	later := mark.turn + 1000
	for i := range s.openWorkspace().Agents {
		if s.openWorkspace().Agents[i].ID == a.ID {
			s.openWorkspace().Agents[i].PhaseSince = &later
		}
	}
	s.chatClearDue(a.ID, mark)
	if s.chatClearPending(a.ID) {
		t.Fatal("the stale Got it still stands")
	}
	if _, read := s.chatReadAt[a.ID]; read {
		t.Fatal("a newer reply was read by an older Got it")
	}
}

// Owner 12-18 D2 (回复即已读): words sent to an agent read the reply they answer; an empty
// Enter reads nothing.
func TestReplyReadsWhatItAnswers(t *testing.T) {
	s, tt, a, reads, pump, cancel := gotItStore(t)
	defer cancel()
	s.markSent(a.ID, "  ")
	if !s.chatUnread(a) {
		t.Fatal("an empty send read the reply")
	}
	s.markSent(a.ID, "thanks, go on")
	pump("the read", func() bool { return !s.chatUnread(a) })
	settle(tt)
	if tt.HasText("Got it") {
		t.Fatalf("the answered reply kept its Got it: %q", tt.Texts())
	}
	select {
	case id := <-reads:
		if id != a.ID {
			t.Fatalf("read %s instead of %s", id, a.ID)
		}
	case <-time.After(testSlow * 2 * time.Second):
		t.Fatal("the Mac was never told")
	}
}

// A long reply says how much is under its fold, inside the bubble, and no pill says More.
func TestFoldSaysHowManyLinesAreUnder(t *testing.T) {
	s := &Store{}
	a := FleetAgent{ID: "apps", Name: "Apps Games"}
	long := strings.Repeat("A long line of the reply.\n", 9) + "Its end"
	replies := []chatReply{{text: long, at: 10}}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Width(320).Children(func() {
			s.chatReplyBubbles(c, InkOf("ink", false), &FleetWorkspace{}, a, replies, 320, func() {})
		})
	}, 390, 844)
	settle(tt)
	shelfShot(tt, "acts-fold.png")
	if !tt.HasText("Show all · +6 lines") || tt.HasText("More") {
		t.Fatalf("the fold does not say what is under it: %q", tt.Texts())
	}
	// The link stands on the words' fade, over their last line, and a finger on it reaches the
	// bubble under the fade (owner 12-18: the design's fade).
	words, _ := tt.Find("A long line of the reply.\nA long line of the reply.\nA long line of the reply.\nA long line of the reply.\nA long line of the reply.\nA long line of the reply.\nA long line of the reply.\nA long line of the reply.\nA long line of the reply.\nIts end")
	link, ok := tt.Find("Show all · +6 lines")
	if !ok || link.Y+link.H > words.Y+words.H+1 || link.Y < words.Y {
		t.Fatalf("the link is not on the folded words: link %+v words %+v", link, words)
	}
	if tt.HasText("…") {
		t.Fatalf("the folded words end in an ellipsis under the fade: %q", tt.Texts())
	}
	tt.FingerDown(link.X+link.W/2, link.Y+link.H/2)
	tt.FingerUp(link.X+link.W/2, link.Y+link.H/2)
	settle(tt)
	if !tt.HasText("Show less") {
		t.Fatalf("a finger on the link did not open the reply: %q", tt.Texts())
	}
	shelfShot(tt, "acts-fold-open.png")
	must(t, tt.Click("Reply 1 of 1 from Apps Games"))
	settle(tt)
	if !tt.HasText("Show all · +6 lines") {
		t.Fatalf("the reply did not fold again: %q", tt.Texts())
	}
	if got := chatFoldWords(false, 1); got != "Show all · +1 line" {
		t.Fatalf("one line under the fold reads %q", got)
	}
}

// Under a finger, a swipe right on a block is Got it and a swipe left is Reply.
func TestFingerSwipesAGotItAndAReply(t *testing.T) {
	s, tt, a, _, _, cancel := gotItStore(t)
	defer cancel()
	tt.SetPreferences(ui.Preferences{Pointer: ui.PointerCoarse, AnyPointer: ui.PointerCoarse, ReduceMotion: true})
	settle(tt)
	swipe := func(dx float32) {
		words := ""
		for _, w := range tt.Texts() {
			if strings.HasPrefix(w, "All 12 links") {
				words = w
			}
		}
		// The feed's bubble: the Bench's row says the same words at the left.
		var r ui.Rect
		ok := false
		for _, n := range tt.AccessAll() {
			if n.Name == words && n.Bounds.X > s.chatSideWidth(1180) {
				r, ok = n.Bounds, true
			}
		}
		if words == "" || !ok {
			t.Fatalf("no reply to swipe: %q", tt.Texts())
		}
		x, y := r.X+r.W/2, r.Y+r.H/2
		tt.FingerDown(x, y)
		for i := 1; i <= 8; i++ {
			tt.FingerMove(x+dx*float32(i)/8, y)
			settle(tt)
		}
		shelfShot(tt, fmt.Sprintf("acts-swipe-%+.0f.png", dx))
		tt.FingerUp(x+dx, y)
		settle(tt)
		settle(tt)
	}
	s.pr.standIn = ""
	swipe(-140)
	if s.pr.standIn != a.ID && s.full != a.ID {
		t.Fatalf("a swipe left did not reply: %q", tt.Texts())
	}
	if s.chatClearPending(a.ID) {
		t.Fatal("a swipe left cleared the block")
	}
	s.openFull("")
	settle(tt)
	swipe(140)
	if !s.chatClearPending(a.ID) || !tt.HasText("Cleared Checker") {
		t.Fatalf("a swipe right was not Got it: %q", tt.Texts())
	}
}
