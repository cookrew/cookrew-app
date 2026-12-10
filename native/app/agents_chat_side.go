package app

import (
	"fmt"

	"github.com/egoist/mygo/ui"
)

// The desk's left panel, Bench & Shelf (owner 12-10): every agent of the room in
// its top part and every artifact in its bottom part, half and half until the
// owner drags the line between them; the panel's right edge drags its width.

const (
	chatSideDefaultW = 260
	chatSideMinW     = 180
	chatSplitMin     = 0.15
)

// chatSideWidth is the panel's width on a page this wide: the owner's, kept to half the page.
func (s *Store) chatSideWidth(page float32) float32 {
	w := s.chatSideW
	if w == 0 {
		w = chatSideDefaultW
	}
	return max(chatSideMinW, min(w, page*0.5))
}

// chatSideSplit is the agents' share of the panel's height, 0.5 until dragged.
func (s *Store) chatSideSplit() float32 {
	if s.chatSplit == 0 {
		return 0.5
	}
	return s.chatSplit
}

// chatShelfItem is an artifact of the room with the agent it is wired to ("" none).
type chatShelfItem struct {
	t     FleetAttachment
	owner string
}

// chatShelf is every artifact of the room once: the agents' (newest agent first) and the loose ones.
func chatShelf(ws *FleetWorkspace, lanes chatStations) []chatShelfItem {
	var out []chatShelfItem
	seen := map[string]bool{}
	add := func(at []FleetAttachment, owner string) {
		for _, t := range at {
			if t.ID != "" && !seen[t.ID] {
				seen[t.ID] = true
				out = append(out, chatShelfItem{t, owner})
			}
		}
	}
	for _, group := range [][]FleetAgent{lanes.waiting, lanes.feed} {
		for i := len(group) - 1; i >= 0; i-- {
			add(group[i].Attachments, group[i].ID)
		}
	}
	for _, a := range lanes.bench {
		add(a.Attachments, a.ID)
	}
	add(ws.Loose, "")
	return out
}

// chatSide draws Bench & Shelf, width w and height h, with its two drag lines.
func (s *Store) chatSide(c *ui.Context, k Ink, ws *FleetWorkspace, lanes chatStations, w, h float32) {
	shelf := chatShelf(ws, lanes)
	// Every agent once: one waiting also stands in the timeline, and must not be listed twice.
	var all []FleetAgent
	seen := map[string]bool{}
	for _, group := range [][]FleetAgent{lanes.waiting, lanes.feed, lanes.bench} {
		for _, a := range group {
			if !seen[a.ID] {
				seen[a.ID] = true
				all = append(all, a)
			}
		}
	}
	const line = 7
	top := max(60, min(h-line-60, (h-line)*s.chatSideSplit()))
	side := ui.Box(c.Key("chat-side")).Size(w, h).Background(k.Paper)
	s.chatTourMark("side", side)
	side.Children(func() {
		ui.Column(c).Size(w, h).Children(func() {
			ui.Scroll(c.Key("chat-side-agents")).Width(w).Height(top).Children(func() {
				ui.Column(c).Width(w).Padding(10, 10, 8, 11).Gap(6).Children(func() {
					chatCaption(c, k, fmt.Sprintf("BENCH · %d AGENTS", len(all)), k.Muted)
					for _, a := range all {
						s.chatSideAgent(c, k, a)
					}
				})
			})
			// The line between the two: dragged, it moves their share of the height.
			split := ui.Box(c.Key("chat-side-split")).Width(w).Height(line).Cursor(ui.CursorResizeNS).
				Label("Resize bench and shelf").Children(func() {
				ui.Box(c).Absolute().Left(10).Right(10).Top(3).Height(1).Background(k.Hair2)
			})
			if _, dy, ok := split.Dragged(); ok && dy != 0 {
				s.chatSplit = max(chatSplitMin, min(1-chatSplitMin, (top+dy)/(h-line)))
			}
			if _, _, ended := split.DragEnded(); ended {
				s.saveShellPrefs() // kept for the next start, once the drag ends
			}
			ui.Scroll(c.Key("chat-side-shelf")).Width(w).Grow(1).MinHeight(0).Children(func() {
				ui.Column(c).Width(w).Padding(6, 10, 10, 11).Gap(5).Children(func() {
					chatCaption(c, k, fmt.Sprintf("SHELF · %d ARTIFACTS", len(shelf)), k.Muted)
					for _, it := range shelf {
						s.chatSideArtifact(c, k, ws, it, w-21)
					}
				})
			})
		})
		// The right edge: dragged, it moves the panel's width.
		edge := ui.Box(c.Key("chat-side-edge")).Absolute().Right(-3).Top(0).Width(6).Height(h).Cursor(ui.CursorResizeEW).
			Label("Resize bench and shelf width").Children(func() {
			ui.Box(c).Absolute().Left(3).Top(0).Width(1).Height(h).Background(k.Hair2)
		})
		if dx, _, ok := edge.Dragged(); ok && dx != 0 {
			s.chatSideW = max(chatSideMinW, w+dx)
		}
		if _, _, ended := edge.DragEnded(); ended {
			s.saveShellPrefs()
		}
	})
}

// chatSideAgent is one agent of the room: face, name, what it is doing; a press picks it
// (one at work is brought into sight in the feed), ↗ its full view.
func (s *Store) chatSideAgent(c *ui.Context, k Ink, a FleetAgent) {
	status := s.statusOf(a)
	if s.chatUnread(a) {
		status = "done"
	}
	word, tone := s.shownWord(a.ID, status, StatusWord(status))
	col, _ := stateColor(k, status)
	col = toneColor(k, tone, col)
	row := ui.Row(c.Key("chat-side-" + a.ID)).FillWidth().AlignItems(ui.Center).Gap(7).Label(a.Name + ", " + word)
	if a.Phase == "offline" && status != "done" {
		row = row.Opacity(0.55)
	}
	row.OnClick(func() {
		if status == "working" || status == "done" || status == "failed" {
			s.slips.jump = a.ID
		}
		s.chatPick(a, status != "waiting")
	}).Children(func() {
		s.chatFace(c, k, a, status, 26, func() { s.chatPick(a, true) })
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Children(func() {
			ui.Text(c, a.Name).Font(k.face()).FontSize(13).TextColor(k.Ink).SingleLine()
			ui.Text(c, word).Font(Mono).FontSize(9.5).TextColor(col).SingleLine()
		})
		if n := len(a.Attachments); n > 0 {
			ui.Text(c, fmt.Sprintf("📎%d", n)).Font(Mono).FontSize(10).TextColor(k.Muted).NoWrap().Shrink(0)
		}
		ui.Text(c, "↗").Font(Mono).FontSize(12).TextColor(k.Muted).NoWrap().Shrink(0).Padding(2, 4).
			Label("Open " + a.Name + " in full").OnClick(func() { s.chatFull(a) })
	})
}

// chatSideArtifact is one artifact: its coin, its title, who it is wired to; a press opens it.
func (s *Store) chatSideArtifact(c *ui.Context, k Ink, ws *FleetWorkspace, it chatShelfItem, w float32) {
	id := it.t.ID
	ui.Row(c.Key("chat-shelf-" + id)).Width(w).AlignItems(ui.Center).Gap(7).Label("Open artifact: " + it.t.Title).
		OnClick(func() { s.openItem(id) }).Children(func() {
		s.coin(c, k, it.t, 18)
		ui.Text(c, it.t.Title).Font(k.face()).FontSize(12.5).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0)
		if a := agentIn(ws, it.owner); a != nil {
			ui.Spacer(c)
			ui.Text(c, a.Name).Font(Mono).FontSize(9.5).TextColor(k.Muted).SingleLine().MaxWidth(w * 0.4).Shrink(0)
		}
	})
}
