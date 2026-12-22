package app

import "github.com/egoist/mygo/ui"

// What the capsule's agents count holds, told where it comes from (owner 12-22: the phone's Active
// card said 2/3, the capsule 1, and the 1 was an unread reply in another workspace):
//
//   - the coin still counts every agent that wants the owner, in every workspace and machine;
//     those from elsewhere are told so in the list head, the icon's label and the Active card,
//     and the coin is hollow when they are all it holds;
//   - the open workspace's agents still on the job — monitoring, a shell running, waiting for
//     subagents — stand in the list under those that want the owner, each with its watch words
//     (owner 12-22: monitoring，shell running，wait subagent这种怎么体现). They are not in the
//     coin: an agent at work does not want the owner (owner 12-18).

// dockElsewhere is how many of the faces are another workspace's or another machine's.
func dockElsewhere(faces []p6Face) int {
	n := 0
	for _, f := range faces {
		if f.remote != nil || f.isAway {
			n++
		}
	}
	return n
}

// agentsElsewhere is dockElsewhere of the capsule's faces, for a view that has no dockPending.
func (s *Store) agentsElsewhere() int {
	s.m17.ensure()
	return dockElsewhere(s.m17HeldFaces(s.p6AgentFaces()))
}

// dockWatching is the open workspace's agents watching a monitor, a shell or their subagents.
func (s *Store) dockWatching() []FleetAgent {
	ws := s.openWorkspace()
	if ws == nil {
		return nil
	}
	var out []FleetAgent
	for _, a := range ws.Agents {
		if s.chatWatching(a) {
			out = append(out, a)
		}
	}
	return out
}

func elsewhereWords(n int) string { return itoa(n) + " elsewhere" }

// dockAgentWords is the agents list's head: "0 need you · 1 replied · 1 elsewhere · 3 watching".
func dockAgentWords(d dockPendingData) string {
	words := itoa(d.waiting) + " need you"
	if r := len(d.faces) - d.waiting; r > 0 {
		words += " · " + itoa(r) + " replied"
	}
	if d.elsewhere > 0 {
		words += " · " + elsewhereWords(d.elsewhere)
	}
	if n := len(d.watching); n > 0 {
		words += " · " + itoa(n) + " watching"
	}
	return words
}

// dockAgentsLabel is the agents icon's name, its count told as the list head tells it.
func dockAgentsLabel(d dockPendingData) string {
	label := dockCountLabel("Agents", len(d.faces), "want you")
	if d.waiting > 0 {
		label += ", " + itoa(d.waiting) + " waiting"
	}
	if d.elsewhere > 0 {
		label += ", " + elsewhereWords(d.elsewhere)
	}
	if n := len(d.watching); n > 0 {
		label += ", " + itoa(n) + " watching"
	}
	return label
}

// dockWatchRow is a watching agent's row: its resting face and its watch words; a press goes in.
func (s *Store) dockWatchRow(c *ui.Context, k Ink, a FleetAgent) {
	word, _ := s.chatWatchWords(a)
	st := s.faceStatus(a.ID, inkStatusOf(s.benchStatus(a)))
	row := s.dockRow(c, k, "dock-watch-"+a.ID, a.Name+", "+word, a.Name, word, s.agentMeta(k, a.ID, a.Harness), false, func() {
		s.dockFacePlate(c, k, func(d float32) {
			s.avatarLive(c, FaceOf(a.ID, a.Harness, st, a.Orch, "regular"), d, st, s.p6FaceNow())
		}, false)
	}, func() { s.dockEnterAgent(p6Face{a: a}) })
	s.agentHold(row, a.ID, a.Name)
}

// heroElsewhere is the Active card's "1 elsewhere": what the capsule counts outside this workspace.
func heroElsewhere(c *ui.Context, k Ink, n int) {
	if n <= 0 {
		return
	}
	t := k.sorbet
	ui.Row(c).MinWidth(20).Height(20).Padding(0, 7).Radius(k.R(10)).AlignItems(ui.Center).Justify(ui.Center).
		Border(1.5, t.black).Shrink(0).Children(func() {
		ui.Text(c, elsewhereWords(n)).Font(k.Face).FontWeight(800).FontSize(sorbetBadge).TextColor(t.black).NoWrap()
	})
}
