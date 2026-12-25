package app

// BACK FROM AN AGENT IN FULL GOES WHERE IT WAS OPENED FROM (owner 12-12: back lands on the
// active agents' page, or, as first designed, on the view one came from; the renderer's
// zoom/full-return.ts, owner 2026-11-17).
//
// The trail remembers the stop each agent was opened from, so its ‹ lands there. An artifact's
// card is not a place on the trail (owner 12-25): it stands beside the conversation or over it,
// apart from which agent is in full, and closing it shows what it stood by. So there is nothing
// to unwind between the two.

// fullTrailMost is enough for any walk a person takes; past it the oldest step is forgotten.
const fullTrailMost = 24

// fullStep is one opening: the stop an agent was opened from, and the agent it opened.
type fullStep struct {
	from Stop
	to   string
}

// openedFull records agent id about to open in full. Opened from another agent's full view (the
// pager, a pick in the box) the step already taken is repointed, so paging past ten agents adds
// no ten steps; opened from a stop a step is added.
func (s *Store) openedFull(id string) {
	if id == "" || id == s.full {
		return
	}
	if s.full != "" {
		if n := len(s.trail); n > 0 && s.trail[n-1].to == s.full {
			s.trail[n-1].to = id
		}
		return
	}
	s.trail = append(s.trail, fullStep{from: s.stop, to: id})
	if len(s.trail) > fullTrailMost {
		s.trail = s.trail[len(s.trail)-fullTrailMost:]
	}
}

// fullStepHere is the trail's last step when it opened the agent now in full.
func (s *Store) fullStepHere() (fullStep, bool) {
	if n := len(s.trail); n > 0 && s.full != "" && s.trail[n-1].to == s.full {
		return s.trail[n-1], true
	}
	return fullStep{}, false
}

// fullBackStop is the stop leaving the agent in full goes to: where it was opened from when
// the trail knows it, else the stop it stands on.
func (s *Store) fullBackStop() Stop {
	if step, ok := s.fullStepHere(); ok {
		return step.from
	}
	return s.stop
}

// leaveFull closes the agent in full and puts the store back on the stop it was opened from.
// With none in full it does nothing, so a stray close leaves the stop alone. An artifact's card
// stays as it is.
func (s *Store) leaveFull() {
	if s.full == "" {
		return
	}
	back := s.fullBackStop()
	if _, ok := s.fullStepHere(); ok {
		s.trail = s.trail[:len(s.trail)-1]
	} else {
		s.trail = nil // a stop or a route moved the view: the walk is over
	}
	s.shutFull()
	s.full, s.card = "", ""
	s.stop = back
}

// shutFull lets go of what the full view standing uses: its terminal, its transcript,
// its watches and the floats it made.
func (s *Store) shutFull() {
	if s.term != nil {
		s.term.Close()
		s.term = nil
	}
	s.letGoChat() // its transcript stays kept: opening it again shows it at once
	s.deep.watchOn = false
}

// fullBackWord is where leaving the agent in full goes, in a word for its ‹.
func (s *Store) fullBackWord() string {
	switch s.fullBackStop() {
	case StopWorkspaces:
		return "workspaces"
	case StopDevices:
		return "devices"
	}
	return "agents"
}

// titleOfItem is a browser's or note's name, "" when it is not in the open workspace.
func (s *Store) titleOfItem(id string) string {
	ws := s.openWorkspace()
	if ws == nil {
		return ""
	}
	_, things := itemsOf(ws, s.canvasOrder(ws))
	return things[id].Title
}
