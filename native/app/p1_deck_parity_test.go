package app

import (
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Reviewer's full view dragged 400 to the left by its head, the press held:
// the card moves with the finger and Checker's preview (DeckPreview) slides in
// beside it (ref-p5.mjs deckdrag).
func TestP1ParityDeckDrag(t *testing.T) {
	s, settle := p2RefStore(t)
	s.openFull("rr-reviewer")
	view := ui.NewTester(s.View, 1180, 760)
	for i := 0; i < 4; i++ {
		view.Frame()
		time.Sleep(30 * time.Millisecond * testSlow)
		settle()
	}
	x, y := float32(14+200), float32(63+58) // the head's empty band, under the state word
	view.Press(x, y)
	view.Frame()
	for i := 1; i <= 20; i++ {
		view.Move(x-400*float32(i)/20, y)
		view.Frame()
	}
	if !s.p1deck.dragging {
		t.Fatalf("the drag did not take: %+v", s.p1deck)
	}
	settle()
	view.Frame()
	view.Frame()
	got := view.Image()
	view.Release(x-400, y)
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	writePNG(t, filepath.Join(out, "p5-deckdrag.png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p5-deckdrag.png"))
	if err != nil {
		t.Fatal(err)
	}
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	// The stage between the header and the pager: the dragged card and the preview beside it.
	crop := image.Rect(0, 49, 1180, 660)
	mean, off, diff := compare(got.SubImage(crop), ref.(sub).SubImage(crop))
	writePNG(t, filepath.Join(out, "p5-deckdrag-diff.png"), diff)
	t.Logf("%-10s %v mean |Δ| %.2f, %.1f%% off", "deckdrag", crop, mean, off*100)
	if mean > 4.5 || off > 0.06 {
		t.Errorf("deckdrag is not the picture it was: mean %.2f (budget 4.50), off %.1f%% (budget 6.0%%)", mean, off*100)
	}
}

// p1DeckDrag drags the full view's head by dx, dy in 20 steps and lets go.
func p1DeckDrag(view *ui.Tester, dx, dy float32, pause time.Duration) {
	x, y := float32(14+200), float32(63+58)
	view.Press(x, y)
	view.Frame()
	for i := 1; i <= 20; i++ {
		view.Move(x+dx*float32(i)/20, y+dy*float32(i)/20)
		view.Frame()
		time.Sleep(pause)
	}
	view.Release(x+dx, y+dy)
	view.Frame()
}

// p1DeckWait settles the store until the agent in full is want, or fails.
func p1DeckWait(t *testing.T, s *Store, view *ui.Tester, settle func(), want string) {
	t.Helper()
	for end := time.Now().Add(2 * time.Second * testSlow); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		settle()
		view.Frame()
		if s.full == want && s.p1deck.pendingKey == "" {
			return
		}
	}
	t.Fatalf("in full: %q, want %q (deck %+v)", s.full, want, s.p1deck)
}

// A drag past half a card pages on; a short slow one goes back; an upward one is the page's.
func TestP1DeckSwipe(t *testing.T) {
	s, settle := p2Store(t)
	s.openFull("rr-reviewer")
	view := ui.NewTester(s.View, 1180, 760)
	for i := 0; i < 4; i++ {
		view.Frame()
		time.Sleep(30 * time.Millisecond * testSlow)
		settle()
	}
	deck := s.deckOf(func() []FleetAgent { _, c := s.fullAgent(); return c }())
	at := s.deckAt(deck)
	next := deck[at+1].id
	p1DeckDrag(view, -100, 0, 20*time.Millisecond) // slow and short: back
	p1DeckWait(t, s, view, settle, "rr-reviewer")
	p1DeckDrag(view, 0, 120, 0) // upward first: not the deck's
	p1DeckWait(t, s, view, settle, "rr-reviewer")
	p1DeckDrag(view, -700, 0, 0) // past half a card: on
	p1DeckWait(t, s, view, settle, next)
}

// The pager's arrows step the deck and stop at its ends, rather than wrap.
func TestP1DeckPagerEnds(t *testing.T) {
	s, settle := p2Store(t)
	crew := func() []FleetAgent { _, c := s.fullAgent(); return c }
	s.openFull("rr-reviewer")
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	settle()
	deck := s.deckOf(crew())
	s.goDeck(deck, 0)
	first := s.full
	view.Frame()
	if err := view.Click("Previous"); err == nil {
		view.Frame()
	}
	p1DeckWait(t, s, view, settle, first) // ‹ at the first card does nothing
	if err := view.Click("Next"); err != nil {
		t.Fatal(err)
	}
	want := deck[1].id
	p1DeckWait(t, s, view, settle, want)
	s.goDeck(deck, len(deck)-1)
	last := s.full
	view.Frame()
	view.Click("Next")
	view.Frame()
	p1DeckWait(t, s, view, settle, last) // › at the last does nothing
}

// ⌥] and ⌥[ page the deck as StageView's keys do; a field that takes text keeps them.
func TestP1DeckKeys(t *testing.T) {
	s, settle := p2Store(t)
	s.openFull("rr-reviewer")
	view := ui.NewTester(s.View, 1180, 760)
	for i := 0; i < 4; i++ {
		view.Frame()
		time.Sleep(30 * time.Millisecond * testSlow)
		settle()
	}
	deck := s.deckOf(func() []FleetAgent { _, c := s.fullAgent(); return c }())
	at := s.deckAt(deck)
	next, prev := deck[at+1].id, "rr-reviewer"
	view.Key(ui.Alt, ui.KeyBracketRight)
	p1DeckWait(t, s, view, settle, next)
	view.Key(ui.Alt, ui.KeyBracketLeft)
	p1DeckWait(t, s, view, settle, prev)
	// In the prompt the keys are the field's: no page turns.
	if err := view.Click("Prompt Reviewer"); err != nil {
		t.Fatal(err)
	}
	view.Frame()
	view.Key(ui.Alt, ui.KeyBracketRight)
	for i := 0; i < 5; i++ {
		view.Frame()
		time.Sleep(20 * time.Millisecond * testSlow)
		settle()
	}
	if s.full != prev || s.p1deck.pendingKey != "" {
		t.Fatalf("a key typed in the prompt turned the deck: in full %q, pending %q", s.full, s.p1deck.pendingKey)
	}
}
