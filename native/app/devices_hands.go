package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// THE DEVICES STOP'S HANDS (DevicesAgents.tsx, ZoomView.tsx · pickFace/pickCard,
// agent-keys.ts, use-agent-keys.ts). A machine's screen holds every agent of
// every workspace, its faces wrapped, and scrolls inside the frame when they are
// more than it holds (devices-agents.css · .da-scroll: the wheel, a touchpad, a
// finger). A face pops its agent's card; the same face again is its full view.
// A workspace's name goes into it. Tab and → step on to the next agent, ⇧Tab
// and ← back, across workspaces and machines; ↑ and ↓ go to the nearest face a
// row up or down on the same screen. Esc, or a press anywhere else on the stop,
// only closes the card.

// dvSpot is one face the keys and a press can stand on (agent-keys.ts · PickSpot).
type dvSpot struct {
	Machine   string
	Workspace string
	Agent     string
	Local     bool
}

func (p dvSpot) key() string { return p.Machine + "|" + p.Agent }

// devicesHands is the stop's state between frames.
type devicesHands struct {
	// pick is this machine's agent whose card is up; another machine's is s.m17.remote.
	pick *dvSpot
	// scroll is each machine's screen's place in its list, by machine id.
	scroll map[string]*ui.ScrollState
	// ring is the faces as the last frame drew them, in order; face where each stood
	// (stage coordinates, as s.m17.face).
	ring []dvSpot
	face map[string]rect
	// reveal is the face the keys went to: its screen scrolls it into sight.
	reveal string
}

func (d *devicesHands) ensure() {
	if d.scroll == nil {
		d.scroll, d.face = map[string]*ui.ScrollState{}, map[string]rect{}
	}
}

// scrollOf is a machine's screen's place, kept for as long as the app runs.
func (d *devicesHands) scrollOf(machine string) *ui.ScrollState {
	d.ensure()
	st := d.scroll[machine]
	if st == nil {
		st = &ui.ScrollState{}
		d.scroll[machine] = st
	}
	return st
}

// dvAtRest: the devices stop is on show, at rest (use-agent-keys.ts · stop()).
func (s *Store) dvAtRest() bool {
	return s.stop == StopDevices && s.full == "" && s.item == "" && s.p6.guest == nil && !s.m15Moving()
}

// dvKeysFree: nothing stands over the stop that keeps its own keys (use-agent-keys.ts ·
// [aria-modal] and focusPlace 'elsewhere'): the board, the wall, a sheet, a menu.
func (s *Store) dvKeysFree() bool {
	return s.dvAtRest() && s.shell.crash == nil && s.board == nil && s.inspector == nil && s.wall == nil &&
		s.creating == nil && s.directories == nil && !s.teams.open() && !s.skinSheet && !s.m13.open() &&
		!s.firstShowing() && (s.routing == nil || !s.routing.open) && s.crashAsk == nil && s.account.sheet == nil &&
		!s.moreOpen && !s.p7RoomUI.Open && s.m17.bar == nil && (s.hints == nil || !s.hints.pairing)
}

// dvPicked is the spot the keys stand on: this machine's card, or another one's.
func (s *Store) dvPicked() *dvSpot {
	if s.dv.pick != nil {
		return s.dv.pick
	}
	if p := s.m17.remote; p != nil {
		return &dvSpot{Machine: p.MachineID, Workspace: p.WorkspaceID, Agent: p.AgentID}
	}
	return nil
}

// dvPress is a face pressed: its card pops; the same face again is its full view.
func (s *Store) dvPress(p dvSpot) {
	if !p.Local {
		s.dv.pick = nil
		s.m17OpenRemote(p.Machine, p.Workspace, p.Agent, s.m17.face[p.Agent], s.m17.faceSeen[p.Agent])
		return
	}
	s.m17.remote = nil
	if s.dv.pick != nil && s.dv.pick.key() == p.key() {
		s.dvOpen(p)
		return
	}
	s.dv.pick = &p
}

// dvOpen is this machine's picked agent in full, its workspace switched to first.
func (s *Store) dvOpen(p dvSpot) {
	s.dv.pick = nil
	s.p6OpenAgent(p.Workspace, p.Agent, true)
}

// dvPickByKey stands on p, as a press would, and brings its face into sight.
func (s *Store) dvPickByKey(p dvSpot) {
	s.dv.reveal = p.key()
	if !p.Local {
		if r := s.m17.remote; r != nil && r.MachineID == p.Machine && r.AgentID == p.Agent {
			return
		}
	}
	if p.Local && s.dv.pick != nil && s.dv.pick.key() == p.key() {
		return
	}
	s.dvPress(p)
}

// dvClose takes the card down, this machine's or another's.
func (s *Store) dvClose() {
	s.dv.pick = nil
	s.m17.remote = nil
}

// dvKeys reads the keys at the devices stop against the faces the last frame drew.
func (s *Store) dvKeys(c *ui.Context) {
	if !s.dvKeysFree() {
		return
	}
	at := s.dvPicked()
	if at != nil && c.Shortcut(0, ui.KeyEscape) {
		s.dvClose()
		return
	}
	if len(s.dv.ring) == 0 {
		return
	}
	var next *dvSpot
	switch {
	case c.Shortcut(0, ui.KeyTab), c.Shortcut(0, ui.KeyRight):
		next = dvStep(s.dv.ring, at, 1)
	case c.Shortcut(ui.Shift, ui.KeyTab), c.Shortcut(0, ui.KeyLeft):
		next = dvStep(s.dv.ring, at, -1)
	case c.Shortcut(0, ui.KeyDown):
		next = s.dvToward(at, 1)
	case c.Shortcut(0, ui.KeyUp):
		next = s.dvToward(at, -1)
	}
	if next != nil {
		s.dvPickByKey(*next)
	}
}

// dvStep is agent-keys.ts · stepRing: one on or back, round from either end;
// from nowhere, the first or the last.
func dvStep(ring []dvSpot, at *dvSpot, by int) *dvSpot {
	if len(ring) == 0 {
		return nil
	}
	here := -1
	if at != nil {
		for i := range ring {
			if ring[i].key() == at.key() {
				here = i
				break
			}
		}
	}
	if here < 0 {
		if by > 0 {
			return &ring[0]
		}
		return &ring[len(ring)-1]
	}
	n := len(ring)
	return &ring[((here+by)%n+n)%n]
}

// dvRowSlack is agent-keys.ts · ROW_SLACK: centres this close stand in one row.
const dvRowSlack = 8

// dvToward is a row up (−1) or down (1) on the same machine's screen, the face
// most nearly in line (agent-keys.ts · nearestToward); from nowhere, the first or
// the last of the ring, as a step is.
func (s *Store) dvToward(at *dvSpot, dir int) *dvSpot {
	here := -1
	if at != nil {
		for i := range s.dv.ring {
			if s.dv.ring[i].key() == at.key() {
				here = i
			}
		}
	}
	if here < 0 {
		return dvStep(s.dv.ring, nil, dir)
	}
	from, ok := s.dv.face[at.key()]
	if !ok {
		return nil
	}
	fx, fy := from.X+from.W/2, from.Y+from.H/2
	best, bestRow := -1, math.Inf(1)
	for i, p := range s.dv.ring {
		r, ok := s.dv.face[p.key()]
		if !ok || p.Machine != at.Machine {
			continue
		}
		y := r.Y + r.H/2
		if (dir > 0 && y > fy+dvRowSlack) || (dir < 0 && y < fy-dvRowSlack) {
			if d := math.Abs(y - fy); d < bestRow {
				best, bestRow = i, d
			}
		}
	}
	if best < 0 {
		return nil
	}
	rowY := s.dv.face[s.dv.ring[best].key()].Y + s.dv.face[s.dv.ring[best].key()].H/2
	pick, gap := -1, math.Inf(1)
	for i, p := range s.dv.ring {
		r, ok := s.dv.face[p.key()]
		if !ok || p.Machine != at.Machine || math.Abs(r.Y+r.H/2-rowY) > dvRowSlack {
			continue
		}
		if d := math.Abs(r.X + r.W/2 - fx); d < gap {
			pick, gap = i, d
		}
	}
	if pick < 0 {
		return nil
	}
	return &s.dv.ring[pick]
}

// dvFace is one face on a machine's screen: a press pops its card, the keys can
// stand on it, and where it is drawn is kept for the card and the rows.
func (s *Store) dvFace(c *ui.Context, m *Machine, ws *FleetWorkspace, a FleetAgent, size float32) {
	p := dvSpot{Machine: m.ID, Workspace: ws.ID, Agent: a.ID, Local: m.Local}
	status := InkStatus(a.Phase)
	if m.Local {
		status = s.statusOf(a)
	}
	s.dv.ring = append(s.dv.ring, p)
	key := p.key()
	el := ui.Box(c).Size(size, size).Radius(size / 2).Key("dv-face-" + a.ID).
		Label(a.Name + ", " + StatusWord(status) + ", on " + m.nameOf())
	if m.Local {
		el.Label(a.Name + ", " + StatusWord(status) + ", in " + ws.Name)
	}
	el.OnClick(func() { s.dvPress(p) })
	// Where the last frame laid it out, in sight or scrolled away (a face out of
	// sight is not painted, so Draw alone would not tell the rows below the fold).
	if b := el.Bounds(); b.W > 0 {
		s.dv.face[key] = rect{float64(b.X), float64(b.Y - s.headH()), float64(b.W), float64(b.H)}
	}
	el.Draw(func(_ *ui.Painter, r ui.Rect) {
		at := rect{float64(r.X), float64(r.Y - s.headH()), float64(r.W), float64(r.H)}
		s.dv.face[key] = at
		if !m.Local {
			// Another machine's card pops from here (m17_remote_pick.go).
			s.m17.face[a.ID] = at
			s.m17.faceSeen[a.ID] = true
		}
	})
	if s.dv.reveal == key {
		s.dv.reveal = ""
		el.ScrollIntoView(ui.ScrollIntoViewOptions{Block: ui.ScrollNearest})
	}
	el.Children(func() { Avatar(c, FaceOf(a.ID, a.Harness, status, a.Orch, weightFor(size)), size) })
}

// dvOutside is the stop under a popped card: a press on it only closes the card
// (ShelfCard.tsx · useOutsidePress), except on the face it popped from, which
// opens that agent (the same face again).
func (s *Store) dvOutside(c *ui.Context, w, h float64) {
	at := s.dvPicked()
	if at == nil || !s.dvAtRest() {
		return
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(float32(w), float32(h)).ZIndex(40).Key("dv-outside").
		Label("Close the card").OnClick(s.dvClose)
	if f, ok := s.dv.face[at.key()]; ok {
		p := *at
		p.Local = s.dv.pick != nil
		At(ui.Box(c).Size(float32(f.W), float32(f.H)).Radius(float32(f.W/2)).ZIndex(41).Key("dv-again").
			Label("Open in full").OnClick(func() { s.dvPress(p) }), f.X, f.Y)
	}
}

// dvCardView is this machine's picked agent's card over the devices stop, at
// the card stop's scale, under its face if it fits (ZoomView.tsx · pickCard,
// ShelfCard.tsx · useFloatSpot).
func (s *Store) dvCardView(c *ui.Context, k Ink, w, h float64) {
	p := s.dv.pick
	if p == nil {
		return
	}
	if !s.dvAtRest() {
		if s.stop != StopDevices || s.full != "" || s.item != "" || s.p6.guest != nil {
			s.dv.pick = nil
		}
		return
	}
	a, ok := s.dvLocalAgent(*p)
	if !ok {
		// The agent went, or its workspace did: the card goes with it.
		s.dv.pick = nil
		return
	}
	face, ok := s.dv.face[p.key()]
	if !ok {
		face = rect{w / 2, h / 2, 2, 0}
	}
	sc := cardStopScale(w, h, w <= p6NarrowW)
	x, y := p4RemoteSpot(face, cardW*sc, cardH*sc, 0, w, h)
	spot := *p
	s.agentCardScaled(c, k, a, x, y, sc, func() { s.dvOpen(spot) })
}

// dvLocalAgent is this machine's agent p stands on, as the feed has it now.
func (s *Store) dvLocalAgent(p dvSpot) (FleetAgent, bool) {
	m := s.localMachine()
	if m == nil || m.Snapshot == nil {
		return FleetAgent{}, false
	}
	for _, ws := range m.Snapshot.Workspaces {
		if ws.ID != p.Workspace {
			continue
		}
		for _, a := range ws.Agents {
			if a.ID == p.Agent {
				return a, true
			}
		}
	}
	return FleetAgent{}, false
}
