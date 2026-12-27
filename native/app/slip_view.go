package app

import "time"

// THE FIRST PAGES OF THE BLOCKS ON THE SCREEN GO FIRST. A feed opened over a line asked for the page of
// every agent in it at once, and they shared the line: with 14 of them on a slow one, the first of the
// two or three a person looks at came with the last. Now a block out of sight waits until those in
// sight have theirs, or failed, or slipViewWait at most. Only a first page waits: whatever a block has
// asked for before is read as ever (slip_tail.go), and this machine's own agents are asked at once.

// slipViewWait is the longest a first page waits for those in sight. At 22 KB/s those came no sooner
// with 3 s than with 2, and the others half a second later (measured 2026-12-28).
var slipViewWait = 2 * time.Second

// slipView is the blocks of a workspace's feed that stand on the screen, as its last whole layout had
// them: what is there now, not where a finger may go.
type slipView struct {
	ws string
	on map[string]bool
}

// slipFirstGoes is whether the first page of agent id is asked for now.
func (s *Store) slipFirstGoes(id string, h *slipHist) bool {
	if !s.PathRelayed || !s.agentsChatOn() || s.chatSheet != "" {
		return true // no line to share, or no feed on the screen
	}
	if h.held.IsZero() {
		h.held = time.Now()
		s.wakeAfter(slipViewWait)
	}
	if time.Since(h.held) >= slipViewWait {
		return true
	}
	v := s.slips.view
	return v.on != nil && v.ws == s.openWorkspace().ID && (v.on[id] || !s.slipViewWaits())
}

// slipFirstDue is a block whose first page has neither come nor failed.
func (h *slipHist) slipFirstDue() bool {
	return h.got == slipTailNone && h.fails == 0 && (h.asking || h.at == "-")
}

// slipViewWaits is whether a block on the screen still waits for its first page.
func (s *Store) slipViewWaits() bool {
	for id := range s.slips.view.on {
		if h := s.slips.hist[id]; h != nil && h.slipFirstDue() {
			return true
		}
	}
	return false
}

// slipViewLaid takes what the feed of workspace ws shows, on nil while a row of it is not measured yet,
// and answers whether another frame is wanted for the pages that wait to know it.
func (s *Store) slipViewLaid(ws string, on map[string]bool) bool {
	v := &s.slips.view
	if on != nil {
		same := v.ws == ws && len(v.on) == len(on)
		for id := range on {
			same = same && v.on[id]
		}
		if same {
			return false
		}
		*v = slipView{ws, on}
	}
	if !s.PathRelayed {
		return false
	}
	for _, h := range s.slips.hist {
		if h.at == "-" && !h.held.IsZero() && time.Since(h.held) < slipViewWait {
			return true
		}
	}
	return false
}
