package app

import (
	"fmt"
	"sort"

	"github.com/egoist/mygo/ui"
)

// The desk's left panel, Bench & Shelf (owner 12-10): every agent of the room in
// its top part and every artifact in its bottom part, half and half until the
// owner drags the line between them; the panel's right edge drags its width.

const (
	chatSideDefaultW = 260
	chatSideMinW     = 180
	chatActiveMinW   = 240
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

// chatShelfItem is an artifact of the room with the agent it is wired to ("" none). mine is
// whether the agent in full holds it (shelfOf).
type chatShelfItem struct {
	t      FleetAttachment
	owner  string
	pinned bool
	mine   bool
}

// chatShelf is every artifact of the room once: the agents' (newest agent first, newest
// wire first within each) and the loose ones.
func chatShelf(ws *FleetWorkspace, lanes chatStations) []chatShelfItem {
	var out []chatShelfItem
	seen := map[string]bool{}
	add := func(at []FleetAttachment, owner string) {
		for i := len(at) - 1; i >= 0; i-- {
			if t := at[i]; t.ID != "" && !seen[t.ID] {
				seen[t.ID] = true
				out = append(out, chatShelfItem{t: t, owner: owner})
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

// shelfOrdered is the Shelf's order (owner 12-10): the pinned artifacts on top, in the
// pinned panel's order, then those of the agent in full (mine, owner 12-15), then the rest;
// within each, by their last change (at, 0 unknown), newest first. One with no known change
// keeps its place after those that have one. A mine artifact names the agent in full (by).
func shelfOrdered(items []chatShelfItem, pinned []string, mine map[string]bool, by string, at func(id string) float64) []chatShelfItem {
	rank := make(map[string]int, len(pinned))
	for i, id := range pinned {
		rank[id] = i
	}
	out := make([]chatShelfItem, len(items))
	when := make(map[string]float64, len(items))
	for i, it := range items {
		_, it.pinned = rank[it.t.ID]
		if it.mine = mine[it.t.ID]; it.mine && by != "" {
			it.owner = by
		}
		out[i] = it
		when[it.t.ID] = at(it.t.ID)
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.pinned != b.pinned {
			return a.pinned
		}
		if a.pinned {
			return rank[a.t.ID] < rank[b.t.ID]
		}
		if a.mine != b.mine {
			return a.mine
		}
		return when[a.t.ID] > when[b.t.ID]
	})
	return out
}

// shelfOf is the room's Shelf as drawn: pinned first, then the agent in full's, then the
// rest, newest change first (shelfOrdered).
func (s *Store) shelfOf(ws *FleetWorkspace, lanes chatStations) []chatShelfItem {
	pinned := cardIDs(railOrdered(s.pinnedCards(), s.railPrefOf(s.railWorkspace()).Order))
	changed := s.m17art().entries
	var mine map[string]bool
	by := ""
	if a := agentIn(ws, s.full); a != nil {
		by, mine = a.ID, make(map[string]bool, len(a.Attachments))
		for _, t := range a.Attachments {
			mine[t.ID] = true
		}
	}
	return shelfOrdered(chatShelf(ws, lanes), pinned, mine, by, func(id string) float64 { return changed[id].At })
}

// shelfAgentErr is why the agent in full's artifact could not be made, given or pinned: said
// in the Shelf, where its artifacts stand (owner 12-15: its sheet has no column to say it in).
func (s *Store) shelfAgentErr(c *ui.Context, k Ink, w float32) {
	st := &s.deep.arts
	if st.err == "" || s.full == "" || st.errAgent != s.full {
		return
	}
	ui.Text(c, st.err).Font(Mono).FontSize(10.5).LineHeight(1.3).TextColor(k.Wait).Wrap().Width(w).Key("shelf-agent-error").Label(st.err)
}

// shelfPress is a press on a Shelf row: the agent in full's own opens under its transcript, or
// folds there (p2_attach.go, as its thumb once did); any other opens in full.
func (s *Store) shelfPress(it chatShelfItem) {
	if it.mine && s.full != "" {
		s.p2ToggleAttach(s.full, it.t.ID)
		return
	}
	s.openItem(it.t.ID)
}

// shelfShown is whether the row is the one open: under the transcript of the agent in full,
// or in full itself in the Active column.
func (s *Store) shelfShown(it chatShelfItem) bool {
	if s.item != "" {
		return s.item == it.t.ID
	}
	st := &s.deep.arts
	return it.mine && s.full != "" && st.open == it.t.ID && st.openFor == s.full
}

// chatSide draws Bench & Shelf, width w and height h, with its two drag lines.
func (s *Store) chatSide(c *ui.Context, k Ink, ws *FleetWorkspace, lanes chatStations, w, h float32) {
	shelf := s.shelfOf(ws, lanes)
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
			// Bench and Shelf build only the rows in view (ui.List): a workspace's 120 agents
			// and 540 artifacts were all built on every frame. Row 0 is the head and what
			// stands under it; the rest keep their state by their id.
			bench := &s.chatLists.bench
			bench.Key = func(i int) any {
				if i == 0 {
					return "bench-head"
				}
				return all[i-1].ID
			}
			ui.List(c.Key("chat-side-agents"), bench, 1+len(all), func(i int) {
				if i == 0 {
					ui.Column(c).Width(w - 21).Gap(6).Children(func() {
						s.chatSideHead(c, k, w-21, "bench", benchTitle(all))
						s.chatNewAgentRows(c, k, w-21) // the harnesses a new agent can take
					})
					return
				}
				s.chatSideAgent(c, k, all[i-1])
			}).Width(w).Height(top).Padding(10, 10, 8, 11).Gap(6)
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
			rows := &s.chatLists.shelf
			rows.Key = func(i int) any {
				if i == 0 {
					return "shelf-head"
				}
				return shelf[i-1].t.ID
			}
			ui.List(c.Key("chat-side-shelf"), rows, 1+len(shelf), func(i int) {
				if i == 0 {
					ui.Column(c).Width(w - 21).Gap(5).Children(func() {
						s.chatSideHead(c, k, w-21, "shelf", fmt.Sprintf("SHELF · %d ARTIFACTS", len(shelf)))
						s.chatNewArtifactRows(c, k, w-21) // the kinds the room's makers make
						s.shelfSecret(c, k, w-21)         // its box, under the row it came from
						s.shelfAgentErr(c, k, w-21)       // the agent in full's failure
					})
					return
				}
				s.chatSideArtifact(c, k, ws, shelf[i-1], w-21)
			}).Width(w).Grow(1).MinHeight(0).Padding(6, 10, 10, 11).Gap(5)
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

// benchPhase is a phase or status as the bench shows it: the bench never marks an agent
// offline (owner 12-10), one that is reads as resting.
func benchPhase(p string) string {
	if p == "offline" {
		return "idle"
	}
	return p
}

// benchStatus is an agent's state on the bench, desk and phone alike. A turn's own state
// (working, needs you, failed) stands as the timeline says it; an unread reply was never meant to
// cover it. At rest, done means a reply the owner has not read: once read it is burnt and the agent
// rests, even while its phase still says replied. A watcher at rest keeps its watch words.
func (s *Store) benchStatus(a FleetAgent) string {
	status := benchPhase(s.statusOf(a))
	if status != "done" && status != "idle" {
		return status
	}
	if s.chatUnread(a) && !s.chatWatching(a) {
		return "done"
	}
	return "idle"
}

// chatSideAgent is one agent of the room: face, name, what it is doing; a press anywhere on
// it opens it in full (owner 12-10: no separate open button).
func (s *Store) chatSideAgent(c *ui.Context, k Ink, a FleetAgent) {
	status := s.benchStatus(a)
	word, tone := s.shownWord(a.ID, status, StatusWord(status))
	col, _ := stateColor(k, status)
	col = toneColor(k, tone, col)
	open := func() { s.chatFull(a) }
	size, h := float32(26), float32(40)
	if k.sorbet != nil {
		size, h = sorbetAgentFace, 58
	}
	side := tapFeel(ui.Row(c.Key("chat-side-"+a.ID)).FillWidth().MinHeight(h).AlignItems(ui.Center).Gap(7).
		Label("Open "+a.Name+", "+word).OnClick(open), k.Ink, 0)
	s.agentHold(side, a.ID, a.Name)
	side.Children(func() {
		s.chatFace(c, k, a, status, size, open)
		if k.sorbet != nil {
			sorbetAgentName(c, k, a.Name, joinMeta(s.agentMeta(k, a.ID, a.Harness), madeByWords(a)))
			ui.Text(c, word).Font(k.Face).FontSize(12).TextColor(col).SingleLine().MaxWidth(100)
		} else {
			ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Children(func() {
				ui.Text(c, a.Name).Font(k.face()).FontSize(13).TextColor(k.Ink).SingleLine()
				ui.Text(c, joinMeta(word, madeByWords(a))).Font(Mono).FontSize(9.5).TextColor(col).SingleLine()
			})
		}
		if n := len(a.Attachments); n > 0 {
			ui.Text(c, fmt.Sprintf("📎%d", n)).Font(Mono).FontSize(10).TextColor(k.Muted).NoWrap().Shrink(0)
		}
	})
}

// chatSideArtifact is one artifact: its coin, its title, who it is wired to; a press opens it (shelfPress).
// Its pin sits at the right end (shelf_pin.go): pinned, it always shows and a press unpins;
// not pinned, a mouse finds it by hovering the row and a finger swipes the row left for it.
func (s *Store) chatSideArtifact(c *ui.Context, k Ink, ws *FleetWorkspace, it chatShelfItem, w float32) {
	touch := shelfTouch(c)
	if touch && !it.pinned && s.itemCard(it.t.ID) != nil {
		s.shelfSwipeRow(c, k, ws, it, w)
		return
	}
	id := it.t.ID
	row := ui.Row(c.Key("chat-shelf-" + id)).Width(w).MinHeight(40).AlignItems(ui.Center).Gap(7).Label("Open artifact: " + it.t.Title)
	hot := row.Hovered()
	if s.shelfShown(it) {
		row.Radius(k.R(8)).InsetShadow(0, 0, 0, 1.5, k.Seal) // open under the transcript beside it
	}
	tapFeel(row.OnClick(func() { s.shelfPress(it) }), k.Ink, 0).Children(func() {
		s.shelfRowFace(c, k, ws, it, w)
		pin := s.pinButton(c, k, "shelf-pin-"+id, id, it.t.Title).Shrink(0)
		if touch {
			pin.Size(pinTapMin, pinTapMin)
		}
		if !it.pinned && !hot && !pin.Focused() {
			pin.Opacity(0)
		}
	})
}

// shelfRowFace is a Shelf row's coin, title and the agent it is wired to, filling the row
// up to its pin.
func (s *Store) shelfRowFace(c *ui.Context, k Ink, ws *FleetWorkspace, it chatShelfItem, w float32) {
	s.coin(c, k, it.t, 18)
	ui.Text(c, it.t.Title).Font(k.face()).FontSize(12.5).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0)
	if a := agentIn(ws, it.owner); a != nil {
		ui.Text(c, a.Name).Font(Mono).FontSize(9.5).TextColor(k.Muted).SingleLine().MaxWidth(w * 0.4).Shrink(0)
	}
}

// benchCounts is the bench split as the sheet's crew counts it: a shell is a plain terminal, not
// an agent (note-crew.ts · noteCrew: shells and served sessions are not crew), so the bench says
// its agents and its shells apart and its agent count is the one the sheet's Agents box shows
// (owner 12-10 patrol: BENCH said 63 while the coboard said 62).
func benchCounts(bench []FleetAgent) (crew, shells int) {
	for _, a := range bench {
		if a.Harness == "shell" {
			shells++
			continue
		}
		crew++
	}
	return crew, shells
}

// benchTitle is the bench's caption: "BENCH · 62 AGENTS", and "· 1 SHELL" when one rests there.
func benchTitle(bench []FleetAgent) string {
	crew, shells := benchCounts(bench)
	out := fmt.Sprintf("BENCH · %d AGENTS", crew)
	if shells > 0 {
		out += fmt.Sprintf(" · %d SHELL", shells)
	}
	return out
}
