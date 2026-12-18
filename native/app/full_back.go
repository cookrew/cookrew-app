package app

// BACK FROM A FULL VIEW GOES WHERE IT WAS OPENED FROM (owner 12-12: 「返回artifacts
// 就直接返回active agents主界面...或者按之前设计的，返回来时的界面」; the renderer's
// zoom/full-return.ts, owner 2026-11-17).
//
// openFull and openItem each set their own stop behind the sheet (an agent's the crew,
// an artifact's the artifacts grid), so leaving one by its ‹ used to land on that stop
// however it was opened — an artifact tapped in the Agents page's Shelf dropped the
// owner into the artifacts view, which says what the Shelf already said. The trail
// remembers the place each full view was opened from, so back lands there instead;
// agent full ↔ artifact full unwind both ways, as the renderer's trail does.

// fullTrailMost is enough for any walk a person takes; past it the oldest step is forgotten.
const fullTrailMost = 24

// fullPlace is a place the store can rest at: a stop, or a full view standing there.
type fullPlace struct {
	stop  Stop
	agent string // the agent in full ("" none)
	item  string // the browser or note in full ("" none)
}

func (p fullPlace) isFull() bool { return p.agent != "" || p.item != "" }

// fullStep is one opening: the place it was opened from, and the full view it opened.
type fullStep struct {
	from fullPlace
	to   fullPlace
}

// placeNow is where the store stands: the full view up, else its resting stop.
func (s *Store) placeNow() fullPlace {
	return fullPlace{stop: s.stop, agent: s.full, item: s.item}
}

// sameFullView is whether two places are the same full view.
func sameFullView(a, b fullPlace) bool {
	return a.agent == b.agent && a.item == b.item && a.isFull()
}

// openedFull records a full view about to open. Opened from the pager (the same kind of
// full view) the step already taken is repointed, so paging past ten cards adds no ten
// steps; opened from anywhere else a step is added.
func (s *Store) openedFull(to fullPlace) {
	from := s.placeNow()
	if !to.isFull() || sameFullView(from, to) {
		return
	}
	if from.isFull() {
		sameKind := to.agent != "" && from.agent != "" || to.item != "" && from.item != ""
		if sameKind {
			if n := len(s.trail); n > 0 && sameFullView(s.trail[n-1].to, from) {
				s.trail[n-1].to = to
			}
			return
		}
	}
	s.trail = append(s.trail, fullStep{from: from, to: to})
	if len(s.trail) > fullTrailMost {
		s.trail = s.trail[len(s.trail)-fullTrailMost:]
	}
}

// fullBackFrom is the place leaving the standing full view goes to: where it was
// opened from when the trail knows it, else the stop it stands on (one stop out).
func (s *Store) fullBackFrom() fullPlace {
	here := s.placeNow()
	if n := len(s.trail); n > 0 && sameFullView(s.trail[n-1].to, here) {
		return s.trail[n-1].from
	}
	return fullPlace{stop: s.stop}
}

// leaveFull closes the full view standing and puts the store back where it was opened
// from. With nothing in full it does nothing, so a stray close leaves the stop alone.
func (s *Store) leaveFull() {
	if s.full == "" && s.item == "" {
		return
	}
	back := s.fullBackFrom()
	if n := len(s.trail); n > 0 && sameFullView(s.trail[n-1].to, s.placeNow()) {
		s.trail = s.trail[:n-1]
	} else {
		s.trail = nil // a stop or a route moved the view: the walk is over
	}
	s.shutFull()
	s.full, s.item, s.card = "", "", ""
	s.stop = back.stop
	if back.agent != "" {
		s.full, s.focus = back.agent, back.agent
	}
	if back.item != "" {
		s.item = back.item
	}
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
	s.deep.arts.fl.clear()
}

// fullBackWord is where leaving the standing full view goes, in a word for its ‹:
// the place it was opened from (an agent's name, an artifact's title, a stop's word).
func (s *Store) fullBackWord() string {
	back := s.fullBackFrom()
	switch {
	case back.agent != "":
		if a, ok := s.agentInFleet(back.agent); ok {
			return a.Name
		}
		return "agents"
	case back.item != "":
		if t := s.titleOfItem(back.item); t != "" {
			return t
		}
		return "artifacts"
	case back.stop == StopArtifacts:
		return "artifacts"
	case back.stop == StopWorkspaces:
		return "workspaces"
	case back.stop == StopDevices:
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
