package app

import (
	"github.com/egoist/mygo/ui"
)

// A card is still stored by the room. Its single placement here is a link,
// not a transfer of ownership. Shared cards follow the newest active station.
type stationArtifacts struct {
	byAgent map[string][]FleetAttachment
	count   map[string]int
	shelf   []FleetAttachment
}

func (a stationArtifacts) total() int {
	n := len(a.shelf)
	for _, items := range a.byAgent {
		n += len(items)
	}
	return n
}

func chatArtifacts(ws *FleetWorkspace, lanes chatStations) stationArtifacts {
	out := stationArtifacts{byAgent: make(map[string][]FleetAttachment), count: make(map[string]int)}
	seen := map[string]bool{}
	place := func(at []FleetAttachment, owner string) {
		for _, t := range at {
			if t.ID == "" || seen[t.ID] {
				continue
			}
			seen[t.ID] = true
			if owner == "" {
				out.shelf = append(out.shelf, t)
			} else {
				out.byAgent[owner] = append(out.byAgent[owner], t)
			}
		}
	}
	for _, group := range [][]FleetAgent{lanes.waiting, lanes.feed} {
		for i := len(group) - 1; i >= 0; i-- {
			place(group[i].Attachments, group[i].ID)
		}
	}
	for _, a := range lanes.bench {
		out.count[a.ID] = len(a.Attachments)
		place(a.Attachments, "")
	}
	place(ws.Loose, "")
	return out
}

// chatAttachments is what a turn holds, w across: its first page as a card (artifact_entry.go), the rest as chips.
func (s *Store) chatAttachments(c *ui.Context, k Ink, items []FleetAttachment, wrap bool, w float32) {
	if len(items) == 0 {
		return
	}
	if lead := s.chatArtifactLead(items); lead >= 0 {
		s.chatArtifactCard(c, k, items[lead], w)
		rest := make([]FleetAttachment, 0, len(items)-1)
		rest = append(rest, items[:lead]...)
		items = append(rest, items[lead+1:]...)
		if len(items) == 0 {
			return
		}
	}
	row := ui.Row(c).Gap(5)
	if wrap {
		row = row.Wrap()
	}
	// A chip is 24 high, 4 under the turn's words and 4 over its keys: under a finger its press
	// reaches half way into each gap (hit_slop.go).
	m := hitSlop(c, fingerFloor, 24, 0, 2)
	row.Children(func() {
		for _, t := range items {
			tapFeelIn(slopRound(c.Key("chat-artifact-"+t.ID), m).Label("Open artifact: "+t.Title).OnClick(func() { s.openArtifactHere(t.ID) }), k.Ink, k.R(8), m).Children(func() {
				slopFace(ui.Row(c).Gap(5).AlignItems(ui.Center).Padding(4, 7).Radius(k.R(8)).InsetShadow(0, 0, 0, 1, k.Hair2).Background(k.Card)).Children(func() {
					s.coin(c, k, t, 16)
					ui.Text(c, t.Title).Font(k.face()).FontSize(12).TextColor(k.Ink).SingleLine().MaxWidth(150)
				})
			})
		}
	})
}
