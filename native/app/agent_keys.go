package app

import (
	"math"
	"sort"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE KEYS AT THE WORKSPACES AND AGENTS STOPS (agent-keys.ts, use-agent-keys.ts ·
// KeysStop 'workspaces' | 'agents'; owner, 2026-12-05: "touch and the keys as the
// web has them, the workspaces page's keys too"). devices_hands.go is the devices
// stop's. Tab and → step on to the next agent, ⇧Tab and ← back; ↑ and ↓ go a row:
// at the workspaces stop to the tile above or below, at the same place in its row
// of faces; on the crew to the nearest face that way. The agent stood on pops the
// card a press on its face pops (the tile's own card; the crew's card), with the
// caret in its reply box. In the box Tab still steps on, and the arrows only
// while it is empty (use-agent-keys.ts · ownsKey 'box'). Esc closes the card.

// remoteBox names another machine's popped card's reply box (m17_remote_pick.go): one is up at a time.
const remoteBox = "\x00remote"

// akHands is the two stops' keys between frames.
type akHands struct {
	// ring is the agents of the stop as the last frame laid them out, in the order
	// the keys walk; at is where each stands on the stage (a face on the crew, its
	// tile at the workspaces stop), for ↑ and ↓.
	ring []dvSpot
	at   map[string]rect
	// pick is the workspaces stop's agent whose card a tile holds up for the keys.
	pick *dvSpot
	// caret is the agent whose reply box takes the focus when next drawn;
	// box the one whose box holds it this frame, and whether its words are empty.
	caret    string
	box      string
	boxEmpty bool
	// step is ← (−1) or → (1) caught by an empty reply box (akReplyBox), for the keys to take.
	step int
	// ownArrows: a focused control that moves with the arrows of its own (the
	// pinned rail's grips, rail_move.go) holds the focus this frame. The keys
	// then leave the arrows to it: asked for as shortcuts they would be
	// claimed before its handler saw them.
	ownArrows bool
}

// takeStep is a ← or → an empty reply box caught, once.
func (h *akHands) takeStep() int {
	n := h.step
	h.step = 0
	return n
}

// newPass lists the faces again as the pass draws them.
func (h *akHands) newPass() {
	h.ring = h.ring[:0]
	if h.at == nil {
		h.at = map[string]rect{}
	}
	clear(h.at)
	h.box, h.boxEmpty = "", false
	h.ownArrows = false
}

// add puts one agent on the ring, where the frame drew it.
func (h *akHands) add(p dvSpot, at rect) {
	if _, seen := h.at[p.key()]; seen {
		return
	}
	h.ring = append(h.ring, p)
	h.at[p.key()] = at
}

// localID is this machine's id on the ring, as the devices stop's spots carry it.
func (s *Store) localID() string {
	if m := s.localMachine(); m != nil {
		return m.ID
	}
	return "local"
}

// akAtRest: the workspaces or the agents stop is on show, at rest (use-agent-keys.ts · stop()).
func (s *Store) akAtRest() bool {
	return (s.stop == StopWorkspaces || s.stop == StopAgents) && s.full == "" && s.item == "" && s.p6.guest == nil && !s.m15Moving()
}

// akReplyBox marks a card's reply box for the keys: the caret goes to it when
// they brought its card (use-agent-keys.ts · focusPickBox), and while it holds
// the focus Tab still steps on (ownsKey · 'box'). id names the box.
func (s *Store) akReplyBox(in ui.Element, id string, words string) {
	given := false
	if s.ak.caret == id {
		in.Focus()
		s.ak.caret, given = "", true
	}
	// Given the focus this frame, it holds it already as far as the keys go: they ask for the
	// arrows this frame, so the next one is claimed before the field takes it as a caret move.
	if given || in.Focused() {
		s.ak.box, s.ak.boxEmpty = id, words == ""
	}
	// ← and → in an empty box are the keys' (ownsKey · 'box'). A text field takes them ahead of
	// any window shortcut (MyGo's editor wants them), so the box catches them itself and leaves
	// the step for the keys at the frame's end; they must not ask for the two as shortcuts while
	// it has the focus, or the claim would pass the box's own handler by.
	empty := words == ""
	in.HandleInput(func(ev ui.InputEvent) bool {
		if !empty || ev.Kind != ui.InputKeyDown || ev.Mods != 0 || (ev.Key != ui.KeyLeft && ev.Key != ui.KeyRight) {
			return false
		}
		s.ak.step = map[bool]int{true: -1, false: 1}[ev.Key == ui.KeyLeft]
		return true
	})
}

// akSides: whether the keys ask for ← and → as shortcuts: on the page, never over a reply box (akReplyBox catches them).
func (s *Store) akSides(c *ui.Context) bool {
	return !c.FocusTakesText()
}

// akMayRead: the keys may be read over what has the focus now. On the page, any
// key; in a popped card's reply box, Tab always and the arrows while it is empty;
// in any other field (the prompt, a name, a sheet's), none.
func (s *Store) akMayRead(c *ui.Context, tab bool) bool {
	if !c.FocusTakesText() {
		return true
	}
	return s.ak.box != "" && (tab || s.ak.boxEmpty)
}

// akPicked is the agent the keys stand on: the crew's open card, or the tile
// holding one up at the workspaces stop (let go of once the tile drops it).
func (s *Store) akPicked() *dvSpot {
	if s.stop == StopAgents {
		if s.card == "" {
			return nil
		}
		for i := range s.ak.ring {
			if s.ak.ring[i].Agent == s.card {
				return &s.ak.ring[i]
			}
		}
		return nil
	}
	p := s.ak.pick
	if p == nil {
		return nil
	}
	if t := s.p6.tiles[p.Workspace]; t == nil || !t.agentMode || t.agent != p.Agent {
		s.ak.pick = nil
		return nil
	}
	return p
}

// akPick stands on p: its card pops, the caret in its reply box.
func (s *Store) akPick(p dvSpot) {
	s.ak.caret = p.Agent
	if s.stop == StopAgents {
		s.card, s.focus = p.Agent, p.Agent
		return
	}
	if was := s.ak.pick; was != nil && was.Workspace != p.Workspace {
		if t := s.p6.tiles[was.Workspace]; t != nil && t.agent == was.Agent {
			t.agentMode = false
		}
	}
	t := s.p6TileOf(p.Workspace)
	t.agentMode, t.agent, t.open, t.linger, t.cardLinger, t.keys = true, p.Agent, false, time.Time{}, time.Time{}, true
	s.ak.pick = &p
}

// akClose takes the card down (Esc).
func (s *Store) akClose() {
	if s.stop == StopAgents {
		s.card, s.focus = "", ""
		return
	}
	if p := s.ak.pick; p != nil {
		if t := s.p6.tiles[p.Workspace]; t != nil {
			t.agentMode = false
		}
	}
	s.ak.pick = nil
}

// akKeys reads the keys at the workspaces and agents stops against the agents the last frame laid out.
func (s *Store) akKeys(c *ui.Context) {
	if !s.akAtRest() || !s.p1NothingElseOver() || !s.keysNoSheet() {
		return
	}
	at := s.akPicked()
	if at != nil && s.akMayRead(c, true) && c.Shortcut(0, ui.KeyEscape) {
		s.akClose()
		return
	}
	if len(s.ak.ring) == 0 {
		return
	}
	var next *dvSpot
	arrows, sides := s.akMayRead(c, false) && !s.ak.ownArrows, s.akSides(c) && !s.ak.ownArrows
	switch step := s.ak.takeStep(); {
	case step != 0 && arrows:
		next = dvStep(s.ak.ring, at, step)
	case s.akMayRead(c, true) && c.Shortcut(0, ui.KeyTab):
		next = dvStep(s.ak.ring, at, 1)
	case s.akMayRead(c, true) && c.Shortcut(ui.Shift, ui.KeyTab):
		next = dvStep(s.ak.ring, at, -1)
	case sides && c.Shortcut(0, ui.KeyRight):
		next = dvStep(s.ak.ring, at, 1)
	case sides && c.Shortcut(0, ui.KeyLeft):
		next = dvStep(s.ak.ring, at, -1)
	case arrows && c.Shortcut(0, ui.KeyDown):
		next = s.akToward(at, 1)
	case arrows && c.Shortcut(0, ui.KeyUp):
		next = s.akToward(at, -1)
	}
	if next != nil {
		s.akPick(*next)
	}
}

// akToward is a row down (1) or up (−1): on the crew the nearest face that way;
// at the workspaces stop the nearest tile that way, at the same place in its
// row of faces (use-agent-keys.ts · moveFrom). From nowhere, a step.
func (s *Store) akToward(at *dvSpot, dir int) *dvSpot {
	if at == nil {
		return dvStep(s.ak.ring, nil, dir)
	}
	from, ok := s.ak.at[at.key()]
	if !ok {
		return nil
	}
	if s.stop == StopAgents {
		i := nearestToward(from, s.ak.ring, s.ak.at, dir, func(dvSpot) bool { return true })
		if i < 0 {
			return nil
		}
		return &s.ak.ring[i]
	}
	// Tiles: each workspace once, at its first agent's place (every agent of a tile stands at the tile).
	i := nearestToward(from, s.ak.ring, s.ak.at, dir, func(p dvSpot) bool { return p.Workspace != at.Workspace })
	if i < 0 {
		return nil
	}
	ws := s.ak.ring[i].Workspace
	place, n := 0, 0
	var row []int
	for j, p := range s.ak.ring {
		if p.Workspace == at.Workspace {
			if p.key() == at.key() {
				place = n
			}
			n++
		}
		if p.Workspace == ws {
			row = append(row, j)
		}
	}
	return &s.ak.ring[row[min(place, len(row)-1)]]
}

// nearestToward is agent-keys.ts · nearestToward: of the spots `keep` allows,
// the nearest row down (dir 1) or up (−1) from `from`, and in it the one most
// nearly in line; −1 past the last row.
func nearestToward(from rect, ring []dvSpot, at map[string]rect, dir int, keep func(dvSpot) bool) int {
	fx, fy := from.X+from.W/2, from.Y+from.H/2
	rowY, found := 0.0, false
	for _, p := range ring {
		r, ok := at[p.key()]
		if !ok || !keep(p) {
			continue
		}
		y := r.Y + r.H/2
		if (dir > 0 && y > fy+dvRowSlack) || (dir < 0 && y < fy-dvRowSlack) {
			if !found || math.Abs(y-fy) < math.Abs(rowY-fy) {
				rowY, found = y, true
			}
		}
	}
	if !found {
		return -1
	}
	best, gap := -1, math.Inf(1)
	for i, p := range ring {
		r, ok := at[p.key()]
		if !ok || !keep(p) || math.Abs(r.Y+r.H/2-rowY) > dvRowSlack {
			continue
		}
		if d := math.Abs(r.X + r.W/2 - fx); d < gap {
			best, gap = i, d
		}
	}
	return best
}

// readingOrder is agent-keys.ts · readingOrder: ids as they stand on screen,
// row by row from the top, each row from the left; one not placed goes last.
func readingOrder(ids []string, at func(string) (x, y float64, ok bool)) []string {
	type spot struct {
		id   string
		x, y float64
	}
	var placed []spot
	var rest []string
	for _, id := range ids {
		if x, y, ok := at(id); ok {
			placed = append(placed, spot{id, x, y})
		} else {
			rest = append(rest, id)
		}
	}
	// Rows first, by a sweep down the sorted heights (a total order, unlike a
	// comparison with slack, which a sort may apply inconsistently), then each row by x.
	sort.SliceStable(placed, func(i, j int) bool { return placed[i].y < placed[j].y })
	out := make([]string, 0, len(ids))
	for start := 0; start < len(placed); {
		end := start + 1
		for end < len(placed) && placed[end].y-placed[start].y <= dvRowSlack {
			end++
		}
		row := placed[start:end]
		sort.SliceStable(row, func(i, j int) bool { return row[i].x < row[j].x })
		for _, p := range row {
			out = append(out, p.id)
		}
		start = end
	}
	return append(out, rest...)
}
