package app

// THE PINNED CARDS' PLACE, PER WORKSPACE: folded or open, the width the owner
// dragged, the order and the groups. Kept in the shell's prefs file
// (shell_state.go · cookrew.agents-rail) when the app has one.

// railPref is one workspace's rail as the owner left it: folded, its dragged
// width, and the order its cards were moved into (rail_grid.go).
type railPref struct {
	Folded bool     `json:"folded,omitempty"`
	Width  float64  `json:"width,omitempty"`
	Order  []string `json:"order,omitempty"`
	// Layout is its groups, tabs and windows (pinned_groups.go); nil until the owner moves one.
	Layout *pdLayout `json:"layout,omitempty"`
}

func (p railPref) empty() bool {
	return !p.Folded && p.Width == 0 && len(p.Order) == 0 && p.Layout == nil
}

// railState is the rail's hands: the prefs by workspace id, the sheet open
// over a narrow stage (the workspace it is open for, "" closed) and the groups' drags.
type railState struct {
	prefs map[string]railPref
	sheet string
	// allPins: the new Agents page shows every pinned card, not only the coboard (rail_grid.go).
	allPins bool
	// The pinned groups' hands (pinned_groups_view.go): the tab dragged, the tab whose
	// drag just ended (its click is no click), the sash or window handle held, and where
	// the groups stood (pd, built this frame; pdLast, the frame before: where a drop lands).
	tab        *pdTabDrag
	tabDropped string
	handle     string
	pd, pdLast pdGeo
}

// railGeo is the gutter's controls' size: a pointer's on a desk, a thumb's on a phone.
type railGeo struct{ ctl float32 }

var deskRail = railGeo{ctl: railControlSize}

// railWorkspace is the open workspace's id, when its pinned cards are the ones in memory.
func (s *Store) railWorkspace() string {
	if ws := s.openWorkspace(); ws != nil {
		return ws.ID
	}
	return ""
}

func (s *Store) railPrefOf(ws string) railPref { return s.rail.prefs[ws] }

// setRailPref keeps ws's rail as p, in a new map (the old one may be read
// elsewhere this frame), and writes the prefs file.
func (s *Store) setRailPref(ws string, p railPref) {
	s.holdRailPref(ws, p)
	s.saveShellPrefs()
}

// holdRailPref is setRailPref without the write: a drag writes once, as it ends.
func (s *Store) holdRailPref(ws string, p railPref) {
	if ws == "" {
		return
	}
	next := make(map[string]railPref, len(s.rail.prefs)+1)
	for id, v := range s.rail.prefs {
		next[id] = v
	}
	if p.empty() {
		delete(next, ws)
	} else {
		next[ws] = p
	}
	s.rail.prefs = next
}

// foldRail folds (or opens) the open workspace's rail beside the crew.
func (s *Store) foldRail(folded bool) {
	ws := s.railWorkspace()
	p := s.railPrefOf(ws)
	p.Folded = folded
	s.setRailPref(ws, p)
}
