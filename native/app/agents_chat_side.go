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
	shelfOwnerMin    = 34 // under this an agent's name on a Shelf row says nothing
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
// person's order, then those of the agent in full (mine, owner 12-15), then the rest;
// within each, by when they were last changed or looked at (at, 0 unknown; owner 12-25), newest first. One with
// no known time keeps its place after those that have one. A mine artifact names the agent in full (by).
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
// rest, last changed or looked at first (shelfOrdered, shelf_recent.go).
func (s *Store) shelfOf(ws *FleetWorkspace, lanes chatStations) []chatShelfItem {
	pinned := cardIDs(pinnedOrdered(s.pinnedCards(), s.panePrefOf(s.paneWorkspace()).Order))
	var mine map[string]bool
	by := ""
	if a := agentIn(ws, s.full); a != nil {
		by, mine = a.ID, make(map[string]bool, len(a.Attachments))
		for _, t := range a.Attachments {
			mine[t.ID] = true
		}
	}
	return shelfOrdered(chatShelf(ws, lanes), pinned, mine, by, s.touchedAt)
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

// shelfPress is a press on a Shelf row: the artifact opens as its card (artifact_pane.go),
// beside the agent in full when it is that agent's own.
func (s *Store) shelfPress(it chatShelfItem) { s.openItem(it.t.ID) }

// shelfShown is whether the row is the one whose card stands this frame.
func (s *Store) shelfShown(it chatShelfItem) bool {
	return s.pane.shown != "" && s.pane.shown == it.t.ID
}

// chatSide draws Bench & Shelf, width w and height h, with its two drag lines.
func (s *Store) chatSide(c *ui.Context, k Ink, ws *FleetWorkspace, lanes chatStations, w, h float32) {
	shelf := s.shelfOf(ws, lanes)
	all := s.benchOf(lanes)
	shells := shellsOf(ws)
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
				s.chatSideAgent(c, k, ws, all[i-1])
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
				if i <= len(shells) {
					return shells[i-1].ID
				}
				return shelf[i-1-len(shells)].t.ID
			}
			ui.List(c.Key("chat-side-shelf"), rows, 1+len(shells)+len(shelf), func(i int) {
				if i == 0 {
					ui.Column(c).Width(w - 21).Gap(5).Children(func() {
						s.chatSideHead(c, k, w-21, "shelf", s.shelfTitleNow(len(shelf), len(shells)))
						s.chatNewArtifactRows(c, k, w-21) // the kinds the room's makers make
						s.shelfSecret(c, k, w-21)         // its box, under the row it came from
						s.shelfAgentErr(c, k, w-21)       // the agent in full's failure
					})
					return
				}
				if i <= len(shells) {
					s.chatSideShell(c, k, shells[i-1], w-21)
					return
				}
				s.chatSideArtifact(c, k, ws, shelf[i-1-len(shells)], w-21)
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
		shelfRing(row, k) // its card stands beside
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

// shelfRing marks the row that is open: a ring round it, clear of its coin and of the words at its end.
func shelfRing(row ui.Element, k Ink) {
	row.Draw(func(p *ui.Painter, r ui.Rect) {
		p.Stroke(ui.Rect{X: r.X - 5, Y: r.Y, W: r.W + 10, H: r.H}, k.Seal, k.R(8), 1.5)
	})
}

// shelfRowFace is a Shelf row's coin, title and the agent it is wired to, filling the row
// up to its pin.
func (s *Store) shelfRowFace(c *ui.Context, k Ink, ws *FleetWorkspace, it chatShelfItem, w float32) {
	s.coin(c, k, it.t, 18)
	a := agentIn(ws, it.owner)
	title := ui.Text(c, it.t.Title).Font(k.face()).FontSize(12.5).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0)
	if a == nil {
		return
	}
	// The artifact is what the row is for: its title is whole first, and its agent's name has what is left.
	room := w - 18 - pinSize - 3*7
	left := room - wordsWidth(c, it.t.Title, k.face(), 12.5, 0) - 2
	if left < shelfOwnerMin {
		left = 0
		if room*0.6 >= shelfOwnerMin {
			left = min(room*0.25, w*0.4) // neither fits: the title keeps three quarters
		}
	}
	title.MinWidth(max(0, min(room-left, room)))
	ui.Text(c, a.Name).Font(Mono).FontSize(9.5).TextColor(k.Muted).SingleLine().MaxWidth(min(left, w*0.4)).Shrink(0)
}

// benchTitle is the bench's caption: "BENCH · 62 AGENTS", the count the sheet's Agents box shows
// (a shell is no agent: benchOf leaves it to the Shelf).
func benchTitle(bench []FleetAgent) string {
	return fmt.Sprintf("BENCH · %d AGENTS", len(bench))
}
