package app

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// M17 · zoom/BarCards.tsx, BarWaitCard.tsx, BarAwayCard.tsx: a bar group's
// card, above the bar. An agent's is the crew's own card (card.go) over the
// face that opened it, with the menu it waits on inside it; an artifact's is
// the troop's item card; another workspace's is read-only, "in <workspace>".
// A press outside, or ×, closes it; a card holding a draft stays.

// m17GroupSize is bar-inbox.ts · groupSize on a desk: how many faces a group shows.
const m17GroupSize = 5

const (
	m17BarGap  = 10.0 // BarCards.tsx · GAP
	m17BarEdge = 8.0  // BarCards.tsx · EDGE
)

// m17BarCard is the bar's open card (bar-pick.ts · BarCard).
type m17BarCard struct {
	Kind string // agent | item
	ID   string
	Away bool
	// Machine is set for another machine's face: its card is read-only, and
	// Open goes there (BarRemote.tsx).
	Machine string
	// At is the change the card was opened for, on that machine's clock.
	At float64
	// face is the face it opened from, in stage coordinates; set while it is open.
	face    rect
	hasFace bool
	// at is when it opened: the face it came from is good for a moment.
	at time.Time
	// p4H is the card's height as the last frame laid it out: BarCards.tsx
	// measures the card before it stands it over the face (hidden until then).
	p4H float64
}

// m17BarOpen opens a card; the same card tapped again closes it and goes on
// (BarGroups.tsx · tapAgent/tapItem): its full view here, or the jump to the
// workspace (or machine) it is in.
func (s *Store) m17BarOpen(kind, id string, away bool, face rect, hasFace bool) {
	s.m17.ensure()
	if b := s.m17.bar; b != nil && b.Kind == kind && b.ID == id && b.Away == away {
		s.m17.bar = nil
		s.m17BarGoTo(kind, id, away)
		return
	}
	s.m17.bar = &m17BarCard{Kind: kind, ID: id, Away: away, face: face, hasFace: hasFace, at: time.Now()}
	s.wakeAfter(700 * time.Millisecond)
}

// m17BarGoTo is the second tap: its full view, or where it lives.
func (s *Store) m17BarGoTo(kind, id string, away bool) {
	if kind == "agent" {
		if away {
			if ws, _ := s.m17AwayAgent(id); ws != nil {
				s.switchFront(ws.ID)
			}
			return
		}
		s.openFull(id)
		return
	}
	if away {
		if art, ok := s.m17ArtifactByID(id); ok {
			for _, ws := range s.localWorkspaces() {
				if ws.ID == art.WorkspaceID {
					s.switchFront(ws.ID)
				}
			}
		}
		return
	}
	s.openItem(id)
}

// m17BarOpenRemote opens another machine's agent or artifact over its face; the
// same card again closes it and goes into that machine (BarGroups.tsx ·
// openRemoteFace).
func (s *Store) m17BarOpenRemote(kind, id, machine, entry string, face rect, hasFace bool, at float64) {
	s.m17.ensure()
	if b := s.m17.bar; b != nil && b.Machine == machine && b.ID == id {
		s.m17.bar = nil
		if s.OpenMachine != nil {
			s.OpenMachine(machine)
		}
		return
	}
	s.m17.bar = &m17BarCard{Kind: kind, ID: id, Machine: machine, At: at, face: face, hasFace: hasFace, at: time.Now()}
	if kind == "item" {
		s.m17RemoteSeen(machine, entry, at)
	}
	s.wakeAfter(700 * time.Millisecond)
}

func (s *Store) m17BarClose() {
	s.m17.bar = nil
}

// m17BarSpot is BarCards.tsx · barCardSpot: centred over the tapped face, kept
// on screen, its foot GAP above whichever is higher, the face or the bar and
// the box (floor); never above the stage's top (ceiling), where it is pinned.
func m17BarSpot(face rect, w, h, vw, floor, ceiling float64) (left, top float64) {
	centre := face.X + face.W/2
	left = math.Min(math.Max(m17BarEdge, centre-w/2), math.Max(m17BarEdge, vw-w-m17BarEdge))
	top = math.Max(ceiling+m17BarEdge, math.Min(face.Y, floor)-m17BarGap-h)
	return math.Round(left), math.Round(top)
}

// m17BarFloor is the top of the highest of the bar and the open prompt over it.
func (s *Store) m17BarFloor(stageH, stageW float64) float64 {
	floor := stageH - dockH - dockBottom
	if s.pr.open || s.pr.pinned {
		// The box takes the bar's place and the controls rise over it, 8 clear
		// (the renderer: box at 700, .zv-controls at 646 in a 760 window).
		floor = math.Min(floor, stageH-dockH-dockBottom-8-dockH)
	}
	return floor
}

// m17BarCardView draws the open card over the bar, if any.
func (s *Store) m17BarCardView(c *ui.Context, k Ink, w, h float64) {
	b := s.m17.bar
	if b == nil || s.full != "" || s.item != "" {
		s.m17.bar = nil
		return
	}
	face := b.face
	if !b.hasFace {
		// No face to stand over (a card reopened after its face left): just above the bar, centred.
		face = rect{w/2 - 1, s.m17BarFloor(h, w), 2, 0}
	}
	if b.Machine != "" {
		s.m17BarRemoteCard(c, k, b, face, w, h)
		return
	}
	switch b.Kind {
	case "agent":
		s.m17BarAgent(c, k, b, face, w, h)
	case "item":
		s.m17BarItem(c, k, b, face, w, h)
	}
}

// m17BarAgent is BarAgentCard: the crew's card, or the menu it waits on.
func (s *Store) m17BarAgent(c *ui.Context, k Ink, b *m17BarCard, face rect, w, h float64) {
	var a *FleetAgent
	if !b.Away {
		if ws := s.frontWorkspace(); ws != nil {
			for i := range ws.Agents {
				if ws.Agents[i].ID == b.ID {
					a = &ws.Agents[i]
					break
				}
			}
		}
		if a == nil {
			s.m17.bar = nil
			return
		}
	}
	if b.Away {
		s.m17BarAway(c, k, b, face, w, h)
		return
	}
	cw, ch := cardW*cardS, cardH*cardS
	// BarCardFrame: the remove mark hanging past the corner (markOverhang) is
	// part of what must fit, on the right and under the stage's top.
	x, y := m17BarSpot(face, cw+cardOverRight, ch, w, s.m17BarFloor(h, w), cardOverTop)
	// Waiting on a menu: the card carries its rows (BarWaitCard.tsx).
	if v := s.m17BarWait(*a); v != nil {
		s.m17WaitCard(c, k, *a, v, x, y, cw)
		return
	}
	s.agentCardAt(c, k, *a, x, y)
}

// m17BarWait is the menu an agent waits on, as the box's own view of it.
func (s *Store) m17BarWait(a FleetAgent) *waitView {
	act := s.activityOf(a)
	if act == nil {
		return nil
	}
	ch := waitChoiceOf(*act)
	if ch == nil {
		return nil
	}
	return answerView(ch, s.pr.answers[a.ID], time.Now())
}

// m17WaitCard is BarWaitCard.tsx: its face and NEEDS YOU, the question, the
// steps, what it asks, its rows, and its two feet.
func (s *Store) m17WaitCard(c *ui.Context, k Ink, a FleetAgent, v *waitView, x, y, cw float64) {
	ch := v.choice
	how, what := footWords(v)
	if s.pr.failed != "" {
		how = s.pr.failed
	}
	At(ui.Column(c).Size(float32(cw), float32(cardH*cardS)).ZIndex(55).Padding(16*cardS, 16*cardS).Gap(8*cardS).
		Background(k.Card).Radius(14*cardS).Border(1.5, k.Wait).Shadow(0, 14, 36, 0, k.Shadow).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Size(40, 40).Radius(20).Background(k.Paper).Children(func() {
				Avatar(c, FaceOf(a.ID, a.Harness, "waiting", a.Orch, "small"), 40)
			}).Label("Open " + a.Name + " in full").OnClick(func() { s.m17BarClose(); s.openFull(a.ID) })
			ui.Column(c).Grow(1).MinWidth(0).Children(func() {
				ui.Text(c, a.Name).Font(Mono).FontSize(12).TextColor(k.Wait).SingleLine()
				ui.Text(c, "NEEDS YOU").Font(Mono).FontSize(9).FontWeight(600).LetterSpacing(0.72).TextColor(k.Wait)
			})
			ui.Text(c, "×").Font(Mono).FontSize(15).TextColor(k.Ink).Key("bar-wait-x").Label("Close " + a.Name + "'s card").OnClick(s.m17BarClose)
		})
		ui.Text(c, ch.Question).Font(Serif).FontSize(13).FontWeight(600).LineHeight(1.3).TextColor(k.Ink).MaxLines(3)
		if ch.Steps != nil {
			step := func(glyph, label string, dir int) {
				ui.Text(c, glyph).Font(Mono).FontSize(12).TextColor(k.Ink).Padding(0, 6).Key("bar-wait-" + label).Label(label).OnClick(func() {
					s.answerMenu(a.ID, ch, map[string]any{"kind": "step", "dir": dir}, nil)
					delete(s.pr.answers, a.ID)
				})
			}
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				step("‹", "Previous question", -1)
				ui.Text(c, itoa(ch.Steps.Done)+" of "+itoa(ch.Steps.Total)+" answered").Font(Mono).FontSize(10).TextColor(k.InkSoft)
				step("›", "Next question", 1)
			})
		}
		ui.Scroll(c).MaxHeight(300).Children(func() {
			ui.Column(c).Gap(5).Children(func() {
				for i := range ch.Options {
					s.waitRow(c, k, a.ID, v, i)
				}
			})
		})
		ui.Row(c).Justify(ui.SpaceBetween).Children(func() {
			ui.Text(c, Caps(how)).Font(Mono).FontSize(8.5).TextColor(k.Muted).SingleLine()
			ui.Text(c, Caps(what)).Font(Mono).FontSize(8.5).TextColor(k.Muted)
		})
		ui.Row(c).Gap(8).Children(func() {
			petCardButton(c, k, "full view ↗", 0).Label("full view").OnClick(func() { s.m17BarClose(); s.openFull(a.ID) })
			petCardButton(c, k, "reply · the box ↓", 0).Label("reply · the box").OnClick(s.promptFocusBar)
		})
	}), x, y).Key("bar-card-" + a.ID).Label(a.Name + " needs you")
}

// promptFocusBar hands the box the agent the bar card selected (BarWaitCard's reply).
func (s *Store) promptFocusBar() {
	s.pr.open, s.pr.pinned = true, true
}

// m17BarAway is BarAwayCard: another workspace's card, read-only: who, where, why it is here.
func (s *Store) m17BarAway(c *ui.Context, k Ink, b *m17BarCard, face rect, w, h float64) {
	ws, ag := s.m17AwayAgent(b.ID)
	if ws == nil || ag == nil {
		s.m17.bar = nil
		return
	}
	cw := cardW * cardS * 0.92
	x, y := m17BarSpot(face, cw, 150, w, s.m17BarFloor(h, w), 0)
	word := "replied"
	if ag.Phase == "waiting" {
		word = "needs you"
	}
	line := word
	if ag.Reply != nil && jsTrim(*ag.Reply) != "" {
		line = word + " · " + firstLine(*ag.Reply)
	}
	At(ui.Column(c).Width(float32(cw)).ZIndex(55).Padding(16*cardS, 16*cardS).Gap(6*cardS).
		Background(k.Card).Radius(14*cardS).Border(1, k.Hair2).Shadow(0, 14, 36, 0, k.Shadow).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Size(40, 40).Radius(20).Background(k.Paper).Children(func() {
				Avatar(c, FaceOf(ag.ID, ag.Harness, InkStatus(ag.Phase), ag.Orch, "small"), 40)
			})
			ui.Column(c).Grow(1).MinWidth(0).Children(func() {
				ui.Text(c, ag.Name).Font(Serif).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine()
				ui.Text(c, "in "+ws.Name).Font(Mono).FontSize(10.5).TextColor(k.Muted).SingleLine()
			})
			ui.Text(c, "×").Font(Mono).FontSize(15).TextColor(k.Ink).Key("bar-away-x").Label("Close " + ag.Name + "'s card").OnClick(s.m17BarClose)
		})
		ui.Text(c, line).Font(Mono).FontSize(11.5).LineHeight(1.39).TextColor(k.InkSoft).MaxLines(4)
		petCardButton(c, k, "Open in "+ws.Name, 0).Label("Open in " + ws.Name).OnClick(func() {
			s.m17BarClose()
			s.switchFront(ws.ID)
		})
	}), x, y).Key("bar-away-" + ag.ID).Label(ag.Name + ", in " + ws.Name)
}

// m17AwayAgent finds an agent in one of the other workspaces.
func (s *Store) m17AwayAgent(id string) (*FleetWorkspace, *FleetAgent) {
	for _, ws := range s.localWorkspaces() {
		w := ws
		for i := range w.Agents {
			if w.Agents[i].ID == id {
				a := w.Agents[i]
				return &w, &a
			}
		}
	}
	return nil, nil
}

// m17BarItem is BarItemCard: ItemCard (p4_item_card.go) in the .item-card
// frame, and how long ago it changed. As BarCards.tsx does, it is laid out
// unseen first and stood over its face once its height is known.
func (s *Store) m17BarItem(c *ui.Context, k Ink, b *m17BarCard, face rect, w, h float64) {
	art, ok := s.m17ArtifactByID(b.ID)
	if !ok {
		s.m17.bar = nil
		return
	}
	it := s.m17ItemFace(art)
	crew := map[string]FleetAgent{}
	if ws := s.frontWorkspace(); ws != nil {
		for _, a := range ws.Agents {
			crew[a.ID] = a
		}
	}
	var since string
	if art.At > 0 {
		at := art.At
		since = m17Since(&at, float64(time.Now().UnixMilli()))
	} else {
		since = m17Since(nil, 0)
	}
	cardH := b.p4H
	x, y := m17BarSpot(face, p4ItemCardW, cardH, w, s.m17BarFloor(h, w), 0)
	card := At(ui.Column(c).Width(p4ItemCardW).ZIndex(55).Padding(14).Gap(12).Background(k.Card).Radius(14).
		Border(1, k.Hair2).Shadow(0, 14, 36, 0, k.Shadow).Opacity(map[bool]float32{true: 1, false: 0}[cardH > 0]).IgnoreInput(cardH == 0).Children(func() {
		s.p4ItemCard(c, k, it, crew, petControls{
			Open:  func() { s.m17BarClose(); s.openItem(art.ID) },
			Close: s.m17BarClose,
		}, func(id string) { s.m17BarClose(); s.openFull(id) }, since, p4ItemCardW-30)
	}), x, y).Key("bar-item-" + art.ID).Label(art.Title)
	if r := card.Bounds(); r.H > 0 && math.Abs(float64(r.H)-b.p4H) > 0.5 {
		b.p4H = float64(r.H)
		c.Invalidate()
	}
}

// m17ArtifactByID is an artifact the bar knows, changed or not.
func (s *Store) m17ArtifactByID(id string) (m17Artifact, bool) {
	a := s.m17art()
	if e, ok := a.entries[id]; ok {
		return e, true
	}
	// On the canvas but quiet since the boot read: its title from the workspace.
	for _, ws := range s.localWorkspaces() {
		for _, at := range ws.Loose {
			if at.ID == id {
				return m17Artifact{ID: id, Kind: at.Kind, Title: at.Title, WorkspaceID: ws.ID, WorkspaceName: ws.Name, At: 0}, true
			}
		}
	}
	return m17Artifact{}, false
}

// m17ItemFace is an artifact as the troop's item card draws it.
func (s *Store) m17ItemFace(art m17Artifact) itemFace {
	// On the open canvas: the card itself, as BarGroups.tsx reads it
	// (itemFaceOf(cardNode, owners)) — its note's words and its page's line.
	if card := s.itemCard(art.ID); card != nil {
		if it, ok := itemFaceOf(*card, s.petOwners()[art.ID]); ok {
			return it
		}
	}
	it := itemFace{ID: art.ID, Kind: art.Kind, Title: art.Title}
	for _, ws := range s.localWorkspaces() {
		for _, at := range ws.Loose {
			if at.ID != art.ID {
				continue
			}
			if at.Host != nil {
				it.Host = *at.Host
			}
			for _, a := range ws.Agents {
				for _, own := range a.Attachments {
					if own.ID == at.ID {
						it.Owners = append(it.Owners, a.ID)
					}
				}
			}
		}
	}
	return it
}
