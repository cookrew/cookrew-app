package app

import "testing"

// ⋯ and the board open from the bar, which the capsule list's veil does not cover:
// opening either closes the list, so two lists never stand one over the other.
func TestBarMenusCloseTheCapsuleList(t *testing.T) {
	s := &Store{stop: StopWorkspaces}
	s.p6.pending = "agents"
	s.openMore()
	if s.p6.pending != "" || !s.moreOpen {
		t.Fatalf("⋯ opened over the agents list: pending %q, menu %v", s.p6.pending, s.moreOpen)
	}
	s.moreOpen = false
	s.p6.pending = "artifacts"
	s.openBoard()
	if s.p6.pending != "" || s.board == nil {
		t.Fatalf("the board opened over the artifacts list: pending %q, board %v", s.p6.pending, s.board != nil)
	}
}
