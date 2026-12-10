package app

import (
	"fmt"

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
			ui.Row(c.Key("chat-artifact-"+t.ID)).Gap(5).AlignItems(ui.Center).Padding(4, 7).
				Radius(k.R(8)).InsetShadow(0, 0, 0, 1, k.Hair2).Background(k.Card).
				Label("Open artifact: " + t.Title).OnClick(func() { s.openItem(t.ID) }).Children(func() {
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
		chatCaption(c, k, fmt.Sprintf("BENCH · %d", len(bench)), k.Muted)
		ui.ScrollHorizontal(c).FillWidth().Height(68).Children(func() {
			ui.Row(c).Gap(6).Children(func() {
				for _, a := range bench {
					ui.Column(c.Key(a.ID)).Width(59).AlignItems(ui.Center).Gap(4).OnClick(func() { s.chatPick(a, true) }).Children(func() {
						s.chatFace(c, k, a, a.Phase, 29, func() { s.chatPick(a, true) })
						ui.Text(c, a.Name).Font(k.face()).FontSize(11).TextColor(k.InkSoft).SingleLine().MaxWidth(58)
						ui.Text(c, "↗").Font(Mono).FontSize(10).TextColor(k.Muted).Label("Open " + a.Name).OnClick(func() { s.chatFull(a) })
					})
				}
			})
		})
	})
}

func (s *Store) chatDesktopBench(c *ui.Context, k Ink, bench []FleetAgent, arts stationArtifacts, width float32) {
	ui.Scroll(c.Key("chat-bench")).Width(width).FillHeight().Background(k.Paper).Children(func() {
		ui.Column(c).Width(width).Padding(11).Gap(7).Children(func() {
			chatCaption(c, k, fmt.Sprintf("BENCH · %d", len(bench)), k.Muted)
			off := false
			for _, a := range bench {
				if a.Phase == "offline" && !off {
					off = true
					chatCaption(c, k, "OFFLINE", k.Muted)
				}
				s.chatBenchMember(c, k, a, arts.count[a.ID])
			}
			if n := len(arts.shelf); n > 0 {
				chatCaption(c, k, fmt.Sprintf("ROOM SHELF · %d", n), k.Muted)
				for _, item := range arts.shelf[:min(8, n)] {
					s.chatAttachments(c, k, []FleetAttachment{item}, false)
				}
			}
		})
	})
}

func (s *Store) chatBenchMember(c *ui.Context, k Ink, a FleetAgent, held int) {
	ui.Row(c.Key(a.ID)).FillWidth().AlignItems(ui.Center).Gap(7).OnClick(func() { s.chatPick(a, true) }).Children(func() {
		s.chatFace(c, k, a, a.Phase, 29, func() { s.chatPick(a, true) })
		ui.Text(c, a.Name).Font(k.face()).FontSize(13).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0)
		ui.Spacer(c)
		if held > 0 {
			ui.Text(c, fmt.Sprintf("📎%d", held)).Font(Mono).FontSize(10).TextColor(k.Muted).NoWrap().Shrink(0)
		}
		ui.Text(c, "↗").Font(Mono).FontSize(12).TextColor(k.Muted).NoWrap().Shrink(0).Padding(2, 4).
			Label("Open " + a.Name + " in full").OnClick(func() { s.chatFull(a) })
	})
}
