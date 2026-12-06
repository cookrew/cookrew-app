package app

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// A WORKSPACE TILE'S HANDS (WorkspaceTile.tsx · useSwipe, showFan, closeSoon, the
// pocket, faceTapOpensAgent): the deck is a fan that a first press opens
// (peeking: it rises over the whole tile), a sideways drag, flick or wheel pages,
// and a press on the open fan opens its front sheet in full; the pocket opens the
// artifacts on the sheet in front. A face's first tap brings its agent up in the
// tile, the second (or its name beside it) goes to the agent.
//
// With the owner's hit rules (workspace-card-demo, T3): a press that travelled
// more than 8 px or was held 400 ms is no click, anywhere on the tile, and
// hovering opens nothing.

const (
	p6FanStep      = 220  // px of the 260 drawing a sheet is paged by (useSwipe(items.length, 220))
	p6FanArm       = 6    // px sideways before a press is the deck's drag
	p6FanFlick     = 0.45 // px/ms that throw the deck half a sheet further
	p6FanLinger    = time.Second
	p6FanWheel     = 40 // wheel DX that turns one sheet
	p6FanWheelRest = 160 * time.Millisecond
	p6TapSlop      = 8 // px a click may travel (T3)
	p6TapHold      = 400 * time.Millisecond
)

// p6Tile is one tile's own state, as WorkspaceTile's hooks hold it.
type p6Tile struct {
	index    int // the sheet in front (artifacts.index)
	open     bool
	openedBy ui.PointerType
	linger   time.Time // when an opened fan closes, zero when it stays
	// the deck's press (useSwipe's gesture)
	press, active, moved bool
	dx, dy               float64
	t0                   time.Time
	// the last press anywhere on the tile, as the T3 rules read it
	downAt, upAt time.Time
	downX, downY float32
	travel       float64
	pointer      ui.PointerType
	wheel        float64
	wheelAt      time.Time
	// the crew's side: an agent's card up in the tile
	agentMode  bool
	agent      string
	cardLinger time.Time
	// keys: the keys put the card up (agent_keys.go): it stays until they move on, a mouse gone or not.
	keys bool
}

func (s *Store) p6TileOf(id string) *p6Tile {
	if s.p6.tiles == nil {
		s.p6.tiles = map[string]*p6Tile{}
	}
	t := s.p6.tiles[id]
	if t == nil {
		t = &p6Tile{}
		s.p6.tiles[id] = t
	}
	return t
}

// pos is where the deck stands, in sheets: its index less the drag, slowed past either end.
func (t *p6Tile) pos(n int, f float32) float64 {
	if !t.active {
		return float64(t.index)
	}
	step := p6FanStep * float64(f)
	p := float64(t.index) - t.dx/step
	if p < 0 || p > float64(n-1) {
		return float64(t.index) - t.dx*0.35/step
	}
	return p
}

func (t *p6Tile) goTo(v float64, n int) {
	t.index = int(math.Max(0, math.Min(float64(max(0, n-1)), math.Round(v))))
}

// tapped is whether the press that just ended may be a click (T3: 8 px, 400 ms).
func (t *p6Tile) tapped() bool {
	if t.travel > p6TapSlop {
		return false
	}
	if !t.downAt.IsZero() && !t.upAt.IsZero() && t.upAt.Sub(t.downAt) >= p6TapHold {
		return false
	}
	return true
}

// watch is the tile's ObserveInput: who presses (mouse or finger), when, and how far it went by the release.
func (s *Store) p6TileWatch(t *p6Tile) func(ui.InputEvent) {
	return func(ev ui.InputEvent) {
		switch ev.Kind {
		case ui.InputPointerDown:
			t.pointer, t.downAt, t.upAt, t.travel, t.keys = ev.Pointer, ev.Time, time.Time{}, 0, false
			t.downX, t.downY = ev.X, ev.Y
		case ui.InputPointerMove, ui.InputPointerUp:
			if !t.downAt.IsZero() && t.upAt.IsZero() {
				t.travel = math.Max(t.travel, math.Hypot(float64(ev.X-t.downX), float64(ev.Y-t.downY)))
			}
			if ev.Kind == ui.InputPointerUp {
				t.upAt = ev.Time
			}
		}
	}
}

// p6FanWheel is the deck's onWheel (useSwipe): a sideways scroll over the fan, open or not,
// turns a sheet each 40 px it gathers (gathering again after 160 ms of rest); an upright one
// goes on to the page. It is the fan's HandleInput: ObserveInput sees presses, not scrolling,
// so the tile's watch never had it (the wheel paged nothing until 2026-12-03).
func (s *Store) p6FanWheel(t *p6Tile, n int) func(ui.InputEvent) bool {
	return func(ev ui.InputEvent) bool {
		if ev.Kind != ui.InputScroll || n == 0 || math.Abs(float64(ev.DX)) <= math.Abs(float64(ev.DY)) {
			return false
		}
		if ev.Time.Sub(t.wheelAt) > p6FanWheelRest {
			t.wheel = 0
		}
		t.wheelAt = ev.Time
		t.wheel += float64(ev.DX)
		if math.Abs(t.wheel) > p6FanWheel {
			t.agentMode = false
			t.goTo(float64(t.index)+math.Copysign(1, t.wheel), n)
			t.wheel = 0
			s.p6FanMoved(t, ev.Time) // the engine's clock, as the lingers and c.After are
		}
		return true
	}
}

// p6FanMoved is the effect on the index: a fan a finger opened goes a second after it turns.
func (s *Store) p6FanMoved(t *p6Tile, now time.Time) {
	if t.open && t.openedBy != ui.PointerMouse && !t.press {
		t.linger = now.Add(p6FanLinger)
	}
}

// p6FanDrag reads the deck's press on el (useSwipe's handlers) as the view is built.
func (s *Store) p6FanDrag(el ui.Element, t *p6Tile, n int, f float32, now time.Time) {
	dx, dy, held := el.Dragged()
	switch {
	case held:
		if !t.press {
			t.press, t.active, t.moved, t.dx, t.dy, t.t0 = true, false, false, 0, 0, now
			if t.pointer != ui.PointerMouse {
				t.linger = time.Time{}
			}
		}
		t.dx += float64(dx)
		t.dy += float64(dy)
		t.travel = math.Max(t.travel, math.Hypot(t.dx, t.dy))
		if !t.active && n > 0 {
			if math.Abs(t.dx) < p6FanArm {
				return
			}
			if math.Abs(t.dy) > math.Abs(t.dx) {
				return // the page's, not the deck's
			}
			t.active, t.moved = true, true
		}
	case el.PressCanceled():
		t.press, t.active, t.dx = false, false, 0
	case t.press:
		t.press = false
		if t.active {
			t.active = false
			ms := math.Max(1, float64(now.Sub(t.t0).Milliseconds()))
			flick := 0.0
			if v := t.dx / ms; math.Abs(v) > p6FanFlick {
				flick = -math.Copysign(1, v)
			}
			t.goTo(float64(t.index)-t.dx/(p6FanStep*float64(f))+flick*0.5, n)
			t.dx = 0
		}
		if t.open && t.pointer != ui.PointerMouse {
			t.linger = now.Add(p6FanLinger)
		}
	}
}

// p6FanHover keeps a fan the mouse opened while the mouse is over it, and closes it a
// second after it leaves; a finger's closes a second after it lifts. Hovering opens nothing.
func (s *Store) p6FanHover(c *ui.Context, t *p6Tile, hovered bool, now time.Time) {
	if !t.open {
		t.linger = time.Time{}
		return
	}
	if t.openedBy == ui.PointerMouse {
		if hovered {
			t.linger = time.Time{}
		} else if t.linger.IsZero() {
			t.linger = now.Add(p6FanLinger)
		}
	}
	if t.linger.IsZero() || t.press {
		return
	}
	if !now.Before(t.linger) {
		t.open, t.linger = false, time.Time{}
		return
	}
	c.After(t.linger.Sub(now))
}

// p6FanClick is the fan's onClick: shut, it opens (showFan); open, its front sheet opens in full.
func (s *Store) p6FanClick(ws *FleetWorkspace, t *p6Tile, deck []FleetAttachment, doorOK bool) {
	if t.moved {
		t.moved = false
		return
	}
	if !t.tapped() || len(deck) == 0 {
		return
	}
	if !t.open {
		t.open, t.openedBy, t.linger, t.agentMode = true, t.pointer, time.Time{}, false
		return
	}
	if doorOK {
		s.p6OpenItems(ws.ID, deck[min(t.index, len(deck)-1)].ID, true)
	}
}

// p6OpenItems is onOpenItems: the artifacts of the workspace, on the item named
// (ZoomView · focusItem, motion.go(full ? 1 : 0, 'items')); full opens it.
func (s *Store) p6OpenItems(wsID, itemID string, full bool) {
	s.openArtifacts(wsID)
	if itemID == "" || !full {
		return
	}
	if front := s.frontWorkspace(); (front != nil && front.ID == wsID && s.Workspace != nil) || s.src == nil {
		s.openItem(itemID)
		return
	}
	s.switchFrontThen(wsID, func(ok bool) {
		if ok && s.stop == StopArtifacts && s.open == wsID {
			s.openItem(itemID)
		}
	})
}

// p6TileFace is a face's press (WorkspaceTile · .dm-head): the first brings its agent's
// card up in the tile, the second — the same face with its card up — goes to it.
func (s *Store) p6TileFace(ws *FleetWorkspace, t *p6Tile, agentID string) {
	if !t.tapped() {
		return
	}
	if t.agentMode && t.agent == agentID {
		s.p6OpenAgent(ws.ID, agentID, false)
		return
	}
	t.agentMode, t.agent, t.open, t.linger = true, agentID, false, time.Time{}
	// The keys go on from the face pressed (ZoomView.tsx · tilePicked).
	s.ak.pick = &dvSpot{Machine: s.localID(), Workspace: ws.ID, Agent: agentID, Local: true}
}

// p6OpenAgent is the tile's onOpen(agentId, full): the crew with its card, or the agent in full.
func (s *Store) p6OpenAgent(wsID, agentID string, full bool) {
	s.openCrew(wsID)
	if agentID == "" {
		return
	}
	if full {
		s.openFull(agentID)
		return
	}
	s.focusAgent(agentID)
}

// p6TileTied is the agents that hold the sheet in front (Fan · .dm-fan-tied).
func p6TileTied(ws *FleetWorkspace, item string) []FleetAgent {
	var out []FleetAgent
	for _, a := range ByStatus(ws.Agents) {
		for _, at := range a.Attachments {
			if at.ID == item {
				out = append(out, a)
				break
			}
		}
	}
	return out
}

// p6FanZ is the fan's place among the tile's layers: under the pocket and the crew at rest
// (z 3), over the whole tile opened (z 10).
func p6FanZ(open bool) int {
	if open {
		return 10
	}
	return 3
}

// p6TileCardLines is how many lines of what the agent said fit over the reply box (words at 12 × 1.4).
func p6TileCardLines(h, f float32) int {
	room := h - f*(10+30+10+8)
	return max(1, min(6, int(room/(f*12*1.4))))
}

// p6TileCard is .dm-ov-layer.on with the picked agent's card (WorkspaceTileCard): its face, name,
// word and what it last said, over the folder. A press on it opens the agent in full; the mouse
// gone from the agent (its row and its card) a second, it goes back to the fan.
func (s *Store) p6TileCard(c *ui.Context, k Ink, ws *FleetWorkspace, t *p6Tile, a FleetAgent, top, w, h, f float32, rowHovered bool) {
	L := func(v float32) float32 { return v * f }
	card := ui.Column(c).Absolute().Left(0).Top(top).Size(w, h).ZIndex(5).Background(k.Card).Shadow(0, L(2), L(6), 0, k.shadow(k.Shadow)).
		Padding(L(10), L(16)).Gap(L(6)).Clip().Key("tile-card").Label("Open " + a.Name + " in full").OnClick(func() {
		if t.tapped() {
			s.p6OpenAgent(ws.ID, a.ID, true)
		}
	})
	card.Children(func() {
		said := ""
		for _, p := range []*string{a.Reply, a.Status, a.Task} {
			if p != nil && *p != "" {
				said = *p
				break
			}
		}
		if said == "" {
			said = StatusWord(InkStatus(a.Phase))
		}
		ui.Text(c, said).Font(Sans).FontSize(L(12)).LineHeight(1.4).TextColor(k.InkSoft).Wrap().MaxWidth(w - L(32)).MaxLines(p6TileCardLines(h, f))
		// Its quick reply, as the web's tile card has it (WorkspaceTileCard · AgentCard · QuickReply), along its foot.
		sc := float64(f)
		s.replyBox(c, k, a, func(v float64) float32 { return float32(v * sc) }, float64((w-L(32))/f), float64(L(16)), float64(h-L(10)-L(30)))
	})
	now := c.Now()
	if t.pointer != ui.PointerMouse || t.keys {
		return
	}
	if rowHovered || card.Hovered() {
		t.cardLinger = time.Time{}
		return
	}
	if t.cardLinger.IsZero() {
		t.cardLinger = now.Add(p6FanLinger)
	}
	if !now.Before(t.cardLinger) {
		t.agentMode, t.cardLinger = false, time.Time{}
		return
	}
	c.After(t.cardLinger.Sub(now))
}
