package app

import (
	"testing"
	"time"
)

// An agent whose tune this device cannot read (a refused read, as a room's member gets): a
// press on its line that asked for it is told why over the box, and the line is then words
// alone — it was a ▾ that opened nothing, every time.
func TestAgentLineWithNoTuneSaysSoAndIsNoPress(t *testing.T) {
	r := newCardsRig(t)
	r.src.cmu.Lock()
	r.src.tuneErr = true
	r.src.cmu.Unlock()
	const id = "rr-reviewer"
	r.s.openFull(id)
	r.tt.Frame()
	r.s.cards.tune = tuneMenu{id: id} // the press on its line (sorbet_agent.go · agentTuneLine)
	r.s.tuningOf(id, r.s.phaseOf(id))
	r.pump("the refused read", func() bool { t := r.s.cards.tuning[id]; return t != nil && t.none })
	if r.s.cards.tune.id != "" {
		t.Fatalf("the tune is still asked open with nothing to draw: %q", r.s.cards.tune.id)
	}
	if got := r.s.failedNow(); got != tuneUnread {
		t.Fatalf("the press was told %q, want %q", got, tuneUnread)
	}
	r.tt.Frame()
	if findPrefix(r.tt, "Model and effort: ") {
		t.Fatalf("the line is still a press: %q", r.tt.Texts())
	}
}

// A refused answer's line goes after its time (wait-answer.ts · FAILED_MS): the menu's foot and
// the bar's card read it with no clock and kept it for the rest of the run.
func TestFailedLineGoesAfterItsTime(t *testing.T) {
	s := &Store{}
	s.pr.failed, s.pr.failAt = answerFailed["refused"], time.Now()
	if got := s.failedNow(); got != answerFailed["refused"] {
		t.Fatalf("a fresh line reads %q", got)
	}
	s.pr.failAt = time.Now().Add(-waitFailed - time.Second)
	if got := s.failedNow(); got != "" {
		t.Fatalf("a line past its time still reads %q", got)
	}
}

// On the screen: an agent's menu drawn long after a refused answer does not carry its line.
func TestWaitMenuDropsAStaleFailedLine(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.chatPick(chatAgentNamed(t, s, "Planner"), true)
	s.pr.failed, s.pr.failAt = answerFailed["refused"], time.Now().Add(-time.Minute)
	settle(tt)
	if !tt.HasText("Allow this edit to CHANGELOG.md?") {
		t.Fatalf("no menu over the box: %q", tt.Texts())
	}
	if tt.HasText(answerFailed["refused"]) {
		t.Fatal("a minute-old refusal still stands in the menu's foot")
	}
}
