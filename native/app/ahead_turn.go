package app

import (
	"slices"
	"strings"
	"time"
)

// THE TURN AHEAD (owner 12-20: 「UIUX先动，再优化后端响应」, optimistic update). Words handed to a
// resting agent start its turn on this screen at once: it stands in the Active feed as working,
// under the prompt just sent, before its machine has said a word. The machine's own report then
// takes the place of what was drawn, and nothing moves if they agree.
//
// What is drawn ahead is worn over the feed's row and the agent's activity, with what the machine
// last said kept beside it. It comes off, and the kept state goes back, when:
//   - the Enter never went (the words go back into the box as before);
//   - the machine moved on without a working phase (a turn over at once);
//   - nothing confirms it within aheadWait.
// A report that the agent works (or waits on the owner) confirms it.

// aheadWait is how long a turn drawn ahead stands with nothing from the machine.
const aheadWait = 8 * time.Second

type aheadTurn struct {
	text  string
	stamp float64 // epoch ms worn as the turn's start
	until time.Time
	// What the machine last said: the row's phase, and the activity (nil: none reported).
	phase   string
	since   *float64
	rowLive bool // the feed's row confirmed it; the activity has not yet
	act     *Activity
	heard   *slipHeard // the round heard before it (nil: none)
}

// aheadRow is id's row in this machine's fleet (nil when it has none).
func (s *Store) aheadRow(id string) *FleetAgent {
	m := s.localMachine()
	if m == nil || m.Snapshot == nil {
		return nil
	}
	for w := range m.Snapshot.Workspaces {
		agents := m.Snapshot.Workspaces[w].Agents
		for i := range agents {
			if agents[i].ID == id {
				return &agents[i]
			}
		}
	}
	return nil
}

// aheadStart draws id's turn ahead of its machine, for words just sent to it. Only an agent at
// rest: one at work shows the words when its harness takes them. A command ("/…") starts no turn.
func (s *Store) aheadStart(id, text string) {
	text = strings.TrimSpace(text)
	row := s.aheadRow(id)
	if row == nil || text == "" || strings.HasPrefix(text, "/") || s.member != nil {
		return
	}
	if row.Phase != "idle" && row.Phase != "replied" {
		return
	}
	if _, on := s.ahead[id]; on {
		return
	}
	if s.recordless(row) {
		return
	}
	if act, ok := s.Activity[id]; ok && (act.Phase == "thinking" || act.Phase == "waiting") {
		return
	}
	t := &aheadTurn{text: text, until: time.Now().Add(aheadWait), phase: row.Phase, since: row.PhaseSince}
	t.stamp = float64(time.Now().UnixMilli())
	if row.PhaseSince != nil {
		t.stamp = max(t.stamp, *row.PhaseSince+1)
	}
	if act, ok := s.Activity[id]; ok {
		kept := act
		t.act = &kept
		t.stamp = max(t.stamp, act.UpdatedAt+1)
	}
	if h := s.slips.heard[id]; h != nil {
		kept := *h
		kept.prompts = slices.Clone(h.prompts)
		t.heard = &kept
	}
	if s.ahead == nil {
		s.ahead = map[string]*aheadTurn{}
	}
	s.ahead[id] = t
	s.aheadWear(id, t)
	// The round hears the prompt as it would from the machine; its own report replaces this one.
	s.slipHeardActivity(s.Activity[id])
	if h := s.slips.heard[id]; h != nil {
		h.ahead = t.stamp
	}
	s.chatLater(aheadWait+50*time.Millisecond, func() { s.aheadExpire(id, t) })
}

// aheadWear puts the turn drawn ahead over the row and the activity.
func (s *Store) aheadWear(id string, t *aheadTurn) {
	if row := s.aheadRow(id); row != nil && !t.rowLive {
		stamp := t.stamp
		row.Phase, row.PhaseSince = "thinking", &stamp
	}
	worn := Activity{TerminalID: id, Agent: true}
	if t.act != nil {
		worn = *t.act
	}
	text, stamp := t.text, t.stamp
	worn.Phase, worn.Prompt, worn.TurnStartedAt, worn.UpdatedAt = "thinking", &text, &stamp, stamp
	worn.PendingInput, worn.Lines, worn.Reply, worn.Glance, worn.WaitChoice = nil, nil, nil, nil, nil
	if s.Activity == nil {
		s.Activity = map[string]Activity{}
	}
	s.Activity[id] = worn
}

// aheadOff takes the turn drawn ahead off. back: the machine never started it, so the row and the
// round go back to what was last said; otherwise only the activity does, for its report to fold on.
func (s *Store) aheadOff(id string, back bool) {
	t := s.ahead[id]
	if t == nil {
		return
	}
	delete(s.ahead, id)
	if t.act != nil {
		s.Activity[id] = *t.act
	} else if back {
		delete(s.Activity, id)
	}
	if !back {
		return
	}
	if row := s.aheadRow(id); row != nil && !t.rowLive {
		row.Phase, row.PhaseSince = t.phase, t.since
	}
	if t.heard != nil {
		s.slips.heard[id] = t.heard
	} else {
		delete(s.slips.heard, id)
	}
}

// aheadExpire: nothing confirmed the turn in its time.
func (s *Store) aheadExpire(id string, t *aheadTurn) {
	if s.ahead[id] == t {
		s.aheadOff(id, true)
	}
}

// aheadFleet runs after the feed is folded: a row the feed wrote at rest again is worn over, one
// it wrote as working is the turn confirmed, and one that moved on at rest ends the turn ahead.
func (s *Store) aheadFleet() {
	for id, t := range s.ahead {
		row := s.aheadRow(id)
		if row == nil {
			s.aheadOff(id, true) // the agent left
			continue
		}
		worn := row.Phase == "thinking" && row.PhaseSince != nil && *row.PhaseSince == t.stamp
		switch {
		case worn || t.rowLive:
		case row.Phase == "thinking" || row.Phase == "waiting":
			t.rowLive = true
		case row.Phase != t.phase || !sameStamp(row.PhaseSince, t.since):
			// At rest in a newer phase: the turn came and went, or the agent went offline.
			t.rowLive = true
			s.aheadOff(id, true)
		default:
			t.phase, t.since = row.Phase, row.PhaseSince
			s.aheadWear(id, t)
		}
	}
}

func sameStamp(a, b *float64) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// aheadReport is a's report reaching a turn drawn ahead; true when it is only the rest the turn
// is ahead of, kept and not drawn. Anything else ends the turn ahead, and the report goes on.
func (s *Store) aheadReport(a Activity) bool {
	t := s.ahead[a.TerminalID]
	if t == nil {
		return false
	}
	if a.Phase == "thinking" || a.Phase == "waiting" {
		s.aheadOff(a.TerminalID, false) // confirmed: the feed's row follows, or is there already
		return false
	}
	if t.act != nil && (a.TurnCount != t.act.TurnCount || !sameStamp(a.TurnStartedAt, t.act.TurnStartedAt)) {
		s.aheadOff(a.TerminalID, true) // a turn over before it was seen working
		return false
	}
	kept := a
	t.act = &kept
	return true
}
