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

func (s *Store) chatAttachments(c *ui.Context, k Ink, items []FleetAttachment, wrap bool) {
	if len(items) == 0 {
		return
	}
	row := ui.Row(c).Gap(5)
	if wrap {
		row = row.Wrap()
	}
	row.Children(func() {
		for _, t := range items {
			tapFeel(ui.Row(c.Key("chat-artifact-"+t.ID)).Gap(5).AlignItems(ui.Center).Padding(4, 7).
				Radius(k.R(8)).InsetShadow(0, 0, 0, 1, k.Hair2).Background(k.Card).
				Label("Open artifact: "+t.Title).OnClick(func() { s.openItem(t.ID) }), k.Ink, k.R(8)).Children(func() {
				s.coin(c, k, t, 16)
				ui.Text(c, t.Title).Font(k.face()).FontSize(12).TextColor(k.Ink).SingleLine().MaxWidth(150)
			})
		}
	})
}

func (s *Store) chatMobileBench(c *ui.Context, k Ink, bench []FleetAgent, arts stationArtifacts) {
	if len(bench) == 0 {
		return
	}
	strip := ui.Column(c).FillWidth().Padding(6, 8).Gap(4).Background(k.Paper)
	s.chatTourMark("side", strip)
	strip.Children(func() {
		chatCaption(c, k, benchTitle(bench), k.Muted)
		ui.ScrollHorizontal(c).FillWidth().Height(68).Children(func() {
			ui.Row(c).Gap(6).Children(func() {
				for _, a := range bench {
					open := func() { s.chatFull(a) }
					tapFeel(ui.Column(c.Key(a.ID)).Width(59).AlignItems(ui.Center).Gap(4).Label("Open "+a.Name).OnClick(open), k.Ink, 0).Children(func() {
						s.chatFace(c, k, a, s.benchStatus(a), 29, open)
						ui.Text(c, a.Name).Font(k.face()).FontSize(11).TextColor(k.InkSoft).SingleLine().MaxWidth(58)
					})
				}
			})
		})
	})
}
