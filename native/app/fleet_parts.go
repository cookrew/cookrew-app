package app

import "slices"

// THE FIRST FLEET COMES IN TWO PARTS (src/main/fleet/parts.ts). No agent's turns can be asked for
// before the fleet is here, and on a machine with hundreds of agents at rest it is 87 KB. So the
// machine sends every agent first, the resting ones without their artifacts and words, and those at
// once after it. A page with no fleet yet stands on the first part: its feed is whole, for an agent
// a feed can show is never cut. A page that has a fleet goes on showing that until both parts are here.

// fleetRest is a workspace's left-out words, its agents in the snapshot's order.
type fleetRest struct {
	Loose  []FleetAttachment `json:"loose"`
	Agents []struct {
		Attachments []FleetAttachment `json:"attachments"`
		Said        string            `json:"said"`
		Reply       *string           `json:"reply"`
		Task        *string           `json:"task"`
		Status      *string           `json:"status"`
	} `json:"agents"`
}

// fleetInParts takes a fleet that comes in two parts: the first part is kept, and drawn when m has
// none; the rest makes it the snapshot it was cut from. Every other event passes as it is, and one
// that finds a part missing starts the feed over. false: there is nothing to fold.
func (s *Store) fleetInParts(m *Machine, e FleetEvent) (FleetEvent, bool) {
	first := s.fleetFirst
	switch {
	case e.Type == "snapshot" && e.More && e.Snapshot != nil:
		s.fleetFirst = e.Snapshot
		if m.Snapshot == nil {
			shown := *e.Snapshot
			shown.short = true
			m.Snapshot = &shown
			s.applyWorkspaceNames()
		}
		return e, false
	case e.Type == "rest":
		s.fleetFirst = nil
		whole, ok := first.with(e)
		if !ok {
			s.resyncFleet()
			return e, false
		}
		return FleetEvent{Type: "snapshot", Snapshot: whole, Mark: e.Mark, Tag: e.Tag}, true
	case e.Type == "snapshot" || e.Type == "resume":
		s.fleetFirst = nil
	case first != nil: // the rest did not come: the line broke between the two
		s.fleetFirst = nil
		s.resyncFleet()
		return e, false
	}
	return e, true
}

// fleetShort is whether the fleet drawn is a first part: an artifact it does not have may still come.
func (s *Store) fleetShort() bool {
	m := s.localMachine()
	return m != nil && m.Snapshot != nil && m.Snapshot.short
}

// shelfTitleNow is the Shelf's head: no count of a Shelf that is still coming.
func (s *Store) shelfTitleNow(artifacts, shells int) string {
	if s.fleetShort() {
		return "SHELF · READING…"
	}
	return shelfTitle(artifacts, shells)
}

// with is the snapshot first was cut from; false when e is not the rest of first.
func (first *FleetSnapshot) with(e FleetEvent) (*FleetSnapshot, bool) {
	if first == nil || first.Rev != e.Rev || len(first.Workspaces) != len(e.Workspaces) {
		return nil, false
	}
	whole := *first
	whole.Workspaces = slices.Clone(first.Workspaces)
	for i, left := range e.Workspaces {
		ws := &whole.Workspaces[i]
		if len(ws.Agents) != len(left.Agents) {
			return nil, false
		}
		ws.Loose, ws.Agents = left.Loose, slices.Clone(ws.Agents)
		for j, l := range left.Agents {
			a := &ws.Agents[j]
			if l.Attachments != nil {
				a.Attachments = l.Attachments
			}
			if l.Said != "" {
				a.Said = l.Said
			}
			if l.Reply != nil {
				a.Reply = l.Reply
			}
			if l.Task != nil {
				a.Task = l.Task
			}
			if l.Status != nil {
				a.Status = l.Status
			}
		}
	}
	return &whole, true
}
