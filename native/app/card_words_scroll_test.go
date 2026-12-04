package app

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// An unfolded reply scrolls under a wheel or a finger, as CardBody.tsx's
// .zv-body.open .zv-words does (overflow-y: auto), so a reply longer than the
// card's room can be read to its end without the full view. Owner, 12-04: the
// card's words could not be scrolled up or down.
func TestCardUnfoldedReplyScrolls(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	for !(s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil && len(s.Activity) > 0) {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("waiting for the crew")
		}
	}
	lines := make([]string, 30)
	for i := range lines {
		lines[i] = fmt.Sprintf("line %02d of the reply", i+1)
	}
	lines[len(lines)-1] = "THE LAST LINE"
	reply := strings.Join(lines, "\n")
	s.Activity["rr-checker"] = Activity{TerminalID: "rr-checker", Agent: true, Phase: "replied", Prompt: ptr("Check the release notes"), Reply: &reply}
	s.card = "rr-checker"

	tt := ui.NewTester(s.View, 1180, 760)
	if err := tt.Click("Show the whole reply"); err != nil {
		t.Fatalf("no more on a cut reply: %v (%q)", err, tt.Texts())
	}
	tt.Frame()
	if _, ok := tt.Find("Show less of the reply"); !ok {
		t.Fatal("the reply did not unfold")
	}
	box, ok := tt.Find("Quick reply to Checker")
	if !ok {
		t.Fatal("no reply box")
	}
	first, ok := tt.Find("line 01 of the reply")
	if !ok {
		t.Fatal("no first line")
	}
	last, ok := tt.Find("THE LAST LINE")
	if ok && last.Y+last.H <= box.Y {
		t.Fatalf("the last line shows before any scroll: %+v over the box %+v", last, box)
	}

	// A wheel over the words scrolls them to their end.
	tt.Scroll(first.X+20, first.Y+20, 0, 4000)
	tt.Frame()
	last, ok = tt.Find("THE LAST LINE")
	if !ok {
		t.Fatalf("no last line after the scroll: %q", tt.Texts())
	}
	if last.Y < first.Y || last.Y+last.H > box.Y {
		t.Fatalf("after the scroll the last line is at %+v, the words start at %+v, the box at %+v", last, first, box)
	}
	if s.card != "rr-checker" {
		t.Fatal("the scroll closed the card")
	}

	// Folded and unfolded again, the words start over from their top.
	if err := tt.Click("Show less of the reply"); err != nil {
		t.Fatal(err)
	}
	if err := tt.Click("Show the whole reply"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	again, ok := tt.Find("line 01 of the reply")
	if !ok || again.Y != first.Y {
		t.Fatalf("unfolded again, the first line is at %+v (ok %v), was %+v", again, ok, first)
	}
}
