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
	// p7Agent and p7Item are another machine's entry as its face showed it when
	// the card opened, and p7ItemAt where that face stood among the machines'
	// items: kept while the card is up, as BarGroups.tsx keeps heldRemote.
	p7Agent  *m17RemoteAgent
	p7Item   *m17RemoteItem
	p7ItemAt int
	// heldFace and heldItem are the face the card opened from, kept in its stack at
	// heldFaceAt / heldItemAt while the card is up (bar-inbox.ts · withHeld).
	heldFace   *p6Face
	heldFaceAt int
	heldItem   *m17Artifact
	heldItemAt int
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
	if kind == "agent" && s.agentsChatEnabled() {
		if ws, a := s.m17AwayAgent(id); a != nil {
			current := s.openWorkspace()
			if current != nil && current.ID == ws.ID {
				s.m17BarClose()
				if !s.agentsChatOn() {
					s.goStop(StopAgents)
				}
				s.chatFind(*a)
				return
			}
			// A different workspace needs confirmation, even if the dock was built
			// from the front workspace while another room was still taking focus.
			if b := s.m17.bar; b != nil && b.Kind == kind && b.ID == id && b.Away {
				s.m17BarClose()
				return
			}
			s.m17.bar = &m17BarCard{Kind: kind, ID: id, Away: true, face: face, hasFace: hasFace, at: time.Now()}
			s.wakeAfter(700 * time.Millisecond)
			return
		}
	}
	// An agent of this workspace goes to its place on the Agents page instead of a card
	// (owner 12-10: the HITL box's agent jumps to it; agents_chat.go brings it into sight).
	if kind == "agent" && !away && s.slipAgent(id) != nil {
		s.m17.bar = nil
		s.slipJump(id)
		return
	}
	if b := s.m17.bar; b != nil && b.Kind == kind && b.ID == id && b.Away == away {
		s.m17.bar = nil
		s.m17BarGoTo(kind, id, away)
		return
	}
	s.m17.bar = &m17BarCard{Kind: kind, ID: id, Away: away, face: face, hasFace: hasFace, at: time.Now()}
	s.wakeAfter(700 * time.Millisecond)
}

// m17BarGoTo is the second tap: its full view, or where it lives.
//
// Another workspace's card goes to it THERE, as the renderer's jump does
// (BarGroups.tsx · goTo → canvas-ui.ts · jumpToNode → zoom-store.ts · jumpTo):
// through the tile's own doors, which move the level's workspace (`s.open`)
// with the switch. A bare switchFront brought the workspace to the front and
// left the agents level drawing the old crew.
func (s *Store) m17BarGoTo(kind, id string, away bool) {
	if kind == "agent" {
		if away {
			if ws, _ := s.m17AwayAgent(id); ws != nil {
				s.p6OpenAgent(ws.ID, id, true)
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
					s.p6OpenItems(ws.ID, id, true)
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
		if b.Kind != "agent" || !s.agentsChatEnabled() {
			s.enterMachine(machine)
		}
		return
	}
	b := &m17BarCard{Kind: kind, ID: id, Machine: machine, At: at, face: face, hasFace: hasFace, at: time.Now()}
	if kind == "item" {
		for i, e := range s.m17RemoteItems() {
			if m17RemoteFaceKey(e.MachineID, e.ID) == id {
				e := e
				b.p7Item, b.p7ItemAt = &e, i
			}
		}
	} else {
		for _, e := range s.m17RemoteAgents() {
			if m17RemoteFaceKey(e.MachineID, e.AgentID) == id {
				e := e
				b.p7Agent = &e
			}
		}
	}
	s.m17.bar = b
	if kind == "item" {
		s.m17RemoteSeen(machine, entry, at)
	}
	s.wakeAfter(700 * time.Millisecond)
}

func (s *Store) m17BarClose() {
	s.m17.bar = nil
}

// m17BarPressedAway is BarCards.tsx · BarCardFrame's outside press: a press
// anywhere but on the card closes it (the stage, the crew, either rail and the
// page pinned there, the header). A press on the bar (its faces' own taps
// decide) or in the prompt box (it speaks to the card's agent) keeps it, as
// does a menu or a remove the card opened, and the words an agent's card
// holds (agentID: its draft, the box's too).
func (s *Store) m17BarPressedAway(card ui.Element, agentID string) bool {
	if !card.PressedOutside() {
		return false
	}
	for _, keep := range s.m17.barKeeps {
		if keep.PressedInside() {
			return false
		}
	}
	if s.cards.menu != nil || s.closing != "" {
		return false
	}
	return agentID == "" || jsTrim(*s.draftOf(agentID)) == ""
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

// m17BarFloor is the top of the bottom row currently holding the dock slot.
func (s *Store) m17BarFloor(stageH, stageW float64) float64 {
	if stageW-s.railShown-s.roleRailShown > p6NarrowW {
		return stageH - dockH - dockBottom
	}
	if s.promptShown() {
		floor := stageH - promptBoxH - promptNarrowBottom
		if s.pr.trayUp {
			floor -= promptTrayRise // the tray's chips float over the pill
		}
		return floor
	}
	return stageH - dockNarrowH - dockBottom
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
	// Waiting on a menu: the card carries its rows (BarWaitCard.tsx), at 1.
	if v := s.m17BarWait(*a); v != nil {
		s.m17WaitCard(c, k, b, *a, v, face, w, h)
		return
	}
	cw, ch := cardW*cardS, cardH*cardS
	// BarCardFrame: the remove mark hanging past the corner (markOverhang) is
	// part of what must fit, on the right and under the stage's top.
	x, y := m17BarSpot(face, cw+cardOverRight, ch, w, s.m17BarFloor(h, w), cardOverTop)
	if s.m17BarPressedAway(s.agentCardAt(c, k, nameAtBar, *a, x, y), a.ID) {
		s.m17BarClose()
	}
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

// m17WaitCard is BarWaitCard.tsx in the pet card's frame (wait-choices.css ·
// .cr-pet-card.wc-card): at 1, 340 wide, as tall as it reads — its face and
// NEEDS YOU with the ×, the question, the steps, its rows (small), and its
// foot — measured first and stood by barCardSpot over the face.
func (s *Store) m17WaitCard(c *ui.Context, k Ink, b *m17BarCard, a FleetAgent, v *waitView, face rect, w, h float64) {
	const cw = 340.0
	floor := s.m17BarFloor(h, w)
	cardH := b.p4H
	x, y := m17BarSpot(face, cw, cardH, w, floor, 0)
	shown := cardH > 0
	card := At(s.waitCardLook(c, k, a, v, float32(math.Max(180, floor-20)), m17LocalReason(a)).ZIndex(55).
		Opacity(map[bool]float32{true: 1, false: 0}[shown]).IgnoreInput(!shown), x, y).Key("bar-card-" + a.ID).Label(a.Name + " needs you")
	if r := card.Bounds(); r.H > 0 && math.Abs(float64(r.H)-b.p4H) > 0.5 {
		b.p4H = float64(r.H)
		c.Invalidate()
	}
	if s.m17BarPressedAway(card, a.ID) {
		s.m17BarClose()
	}
}

// waitCardLook is the card itself (BarWaitCard.tsx · .cr-pet-card.wc-card),
// as tall as it reads up to maxH (0: no bound): the bar's, and a pet's. The
// bar's carries ✓ and – before its × (hitl: its reason; nil for none).
func (s *Store) waitCardLook(c *ui.Context, k Ink, a FleetAgent, v *waitView, maxH float32, hitl *m17HitlReason) ui.Element {
	ch := v.choice
	const cw = 340.0
	card := ui.Column(c).Width(cw).Padding(10, 12, 12, 12).Gap(8).
		Background(k.Card).Radius(k.R(14)).Border(1, k.Hair2).Shadow(0, 14, 36, 0, k.shadow(k.Shadow)).Clip()
	if maxH > 0 {
		card.MaxHeight(maxH)
	}
	return card.Children(func() {
		// .cr-pet-card-head: the face (36), who (9 after), the × in its corner.
		ui.Row(c).FillWidth().Height(36).Gap(9).AlignItems(ui.Center).Children(func() {
			tapFeel(ui.Box(c).Size(36, 36).Children(func() {
				s.inkFace(c, FaceOf(a.ID, a.Harness, "waiting", a.Orch, "regular"), 36, "waiting")
			}).Label("Open "+a.Name+" in full").OnClick(func() { s.m17BarClose(); s.openFull(a.ID) }), k.Ink, 0)
			ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(2).Children(func() {
				ui.Text(c, a.Name).Font(k.face()).FontSize(15).FontWeight(600).LineHeight(1.2).TextColor(k.Ink).SingleLine().Height(18).Translate(0, -2)
				ui.Text(c, "NEEDS YOU").Font(Mono).FontSize(9.5).FontWeight(600).LetterSpacing(0.95).LineHeight(1.3).TextColor(k.Wait).NoWrap().Height(12.35).Translate(0, -1)
			})
			// ✓ and – just before the ×, as round as it (owner 12-05: read, later, close).
			ui.Row(c).Gap(m17ButtonGap).Margin(-4, -6, 0, 0).AlignSelf(ui.Start).Children(func() {
				s.m17HitlButtons(c, k, hitl, m17WaitX)
				tapFeel(ui.Box(c).Size(28, 28).Radius(k.R(8)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
					ui.Text(c, "×").Font(Mono).FontSize(18).LineHeight(1).TextColor(k.Muted).Translate(0, -1)
				}).Key("bar-wait-x").Label("Close "+a.Name+"'s card").OnClick(s.m17BarClose), k.Ink, k.R(8))
			})
		})
		// .wc-card-ask: the question, the steps, the rows, 6 apart.
		ui.Column(c).FillWidth().Gap(6).Shrink(1).MinHeight(0).Children(func() {
			p4Lines(c, ch.Question, ui.Span{Font: k.face(), Size: 13, Weight: 600, Color: k.Ink}, float32(cw-24-2), 13*1.3, 2)
			if ch.Steps != nil {
				step := func(glyph, label string, dir int) {
					tapFeel(ui.Text(c, glyph).Font(Mono).FontSize(12).TextColor(k.Ink).Padding(0, 6).Key("bar-wait-"+label).Label(label).OnClick(func() {
						s.answerMenu(a.ID, ch, map[string]any{"kind": "step", "dir": dir}, nil)
						delete(s.pr.answers, a.ID)
					}), k.Ink, 0)
				}
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					step("‹", "Previous question", -1)
					ui.Text(c, itoa(ch.Steps.Done)+" of "+itoa(ch.Steps.Total)+" answered").Font(Mono).FontSize(10).TextColor(k.InkSoft)
					step("›", "Next question", 1)
				})
			}
			ui.Scroll(c).FillWidth().Shrink(1).MinHeight(0).Children(func() {
				ui.Column(c).FillWidth().Gap(5).Children(func() {
					for i := range ch.Options {
						r := waitRowLook(c, k, func(v float64) float32 { return float32(v) }, v, i, true)
						if v.sent != noneSent {
							continue
						}
						index := i
						tapFeel(r.OnClick(func() { s.tapRow(a.ID, index) }), k.Ink, k.R(9))
					}
				})
			})
			if failed := s.failedNow(); failed != "" {
				ui.Text(c, failed).Font(Mono).FontSize(10).TextColor(k.Wait).Wrap()
			}
		})
		// .wc-foot.wc-card-foot: the full view and the hand-over to the box, apart.
		ui.Row(c).FillWidth().Padding(0, 2).Justify(ui.SpaceBetween).Children(func() {
			foot := func(word, label string, tap func()) {
				tapFeel(ui.Box(c).Padding(2, 0).Label(label).OnClick(tap), k.Ink, 0).Children(func() {
					ui.Text(c, Caps(word)).Font(Mono).FontSize(9).LineHeight(1.4).LetterSpacing(0.54).TextColor(k.Muted).NoWrap().Height(12.6).Translate(0, -1)
				})
			}
			foot("full view ↗", "full view", func() { s.m17BarClose(); s.openFull(a.ID) })
			foot("reply · the box ↓", "reply · the box", s.promptFocusBar)
		})
	})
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
	status := InkStatus(ag.Phase)
	// BarGroups.tsx: `${word} · ${line}` — its state's word and zoom-model.ts · lineOf.
	line := StatusWord(status) + " · " + s.m17AwayLine(*ag)
	agent := *ag
	if s.agentsChatEnabled() {
		s.m17AwayCard(c, k, b, face, w, h, m17Away{
			face:  func() { s.agentFace(c, k, agent.ID, agent.Harness, status, agent.Orch, 32, "small") },
			title: agent.Name, where: ws.Name, key: "bar-away-" + agent.ID, openLabel: "Open workspace",
			open: func() { s.chatOpenWorkspace(ws.ID, agent.ID) },
		})
		return
	}
	s.m17AwayCard(c, k, b, face, w, h, m17Away{
		face:  func() { s.agentFace(c, k, agent.ID, agent.Harness, status, agent.Orch, 32, "small") },
		title: ag.Name, where: ws.Name, line: line, key: "bar-away-" + ag.ID, hitl: m17LocalReason(agent),
		open: func() {
			s.m17BarClose()
			s.m17BarGoTo("agent", agent.ID, true)
		},
	})
}

// m17Away is BarAwayCard's props: machine and since are another machine's (BarRemote.tsx).
type m17Away struct {
	face                                    func()
	title, where, machine, line, since, key string
	open                                    func()
	openLabel                               string
	// hitl is an agent's reason: ✓ and – and a × stand in the card's corner (nil: none).
	hitl *m17HitlReason
}

// m17AwayCard is BarAwayCard: read-only — who or what, where, why it is here, and the way there.
func (s *Store) m17AwayCard(c *ui.Context, k Ink, b *m17BarCard, face rect, w, h float64, a m17Away) {
	cardH := b.p4H
	x, y := m17BarSpot(face, 280, cardH, w, s.m17BarFloor(h, w), 0)
	shown := cardH > 0
	where := "in " + a.where
	openWord := "Open in " + a.where
	// .zv-away-card.remote: where it is and the way there in the seal's colour.
	whereCol, openCol := k.InkSoft, k.Ink
	if a.machine != "" {
		where += " · on " + a.machine
		openWord = "Open on " + a.machine
		whereCol, openCol = k.Seal, k.Seal
	}
	if a.openLabel != "" {
		openWord = a.openLabel
	}
	// An agent's reason puts ✓, – and × in the card's top right corner, the words beside them narrower.
	head := float32(208)
	if a.hitl != nil {
		// The card's 280 less its left 14, the face and its 10, the buttons 6 from the edge, and 4 clear.
		head = 280 - 14 - 42 - (6 + m17ButtonsW(m17WaitX, 3)) - 4
	}
	// .cr-pet-card.zv-away-card: 280 wide, 12/14 in, its parts 8 apart (a flex column: no margin collapses).
	card := At(ui.Column(c).Width(280).ZIndex(55).Padding(12, 14).Gap(8).
		Background(k.Card).Radius(k.R(14)).Border(1, k.Hair2).Shadow(0, 14, 36, 0, k.shadow(k.Shadow)).
		Opacity(map[bool]float32{true: 1, false: 0}[shown]).IgnoreInput(!shown).Children(func() {
		if a.hitl != nil {
			ui.Row(c).Absolute().Top(6).Right(6).Gap(m17ButtonGap).ZIndex(2).Children(func() {
				s.m17HitlButtons(c, k, a.hitl, m17WaitX)
				m17HitlButton(c, k, m17WaitX, "×", "Close "+a.title+"'s card", "bar-away-x", s.m17BarClose)
			})
		}
		// .zv-away-head: the face (32), 10 to the name (Inter 16/700) over where it is (mono 11/1.3).
		ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Size(32, 32).AlignItems(ui.Center).Justify(ui.Center).Children(a.face)
			ui.Column(c).Width(head).Children(func() {
				ui.Text(c, a.title).Font(Sans).FontSize(16).FontWeight(700).TextColor(k.Ink).SingleLine().Height(20)
				// It wraps (another machine's runs to two lines), 14.3 to a line, the mono lifted 2.
				ww, _ := c.MeasureText(0, ui.Span{Text: where, Font: Mono, Size: 11})
				lines := max(1, float32(math.Ceil(float64((ww+0.22*float32(len([]rune(where))))/head))))
				ui.Text(c, where).Font(Mono).FontSize(11).LineHeight(1.3).LetterSpacing(0.22).TextColor(whereCol).Wrap().Width(head).
					Height(14.3*lines).Translate(0, -2)
			})
		})
		// .zv-away-line: 13/1.4 in the soft ink, three lines at most.
		if a.line != "" {
			ui.Box(c).FillWidth().Margin(8, 0, 0, 0).MaxHeight(13 * 1.4 * 3).Clip().Children(func() {
				p4Lines(c, a.line, ui.Span{Font: Sans, Size: 13, Color: k.InkSoft}, 250, 13*1.4, -1)
			})
		} else {
			steadyGap(c)
		}
		// .cr-pet-since: a <p> in the page's 16px Inter, its own 1em above and under, in rose.
		if a.since != "" {
			ui.Text(c, a.since).Font(Sans).FontSize(16).TextColor(k.Wait).NoWrap().Height(20).Margin(16, 0, 16, 0)
		} else {
			steadyGap(c)
		}
		// .zv-away-open: the way there, the card's width, 32 high, on its 1.5 ink edge (drawn 1 at ×1).
		tapFeel(ui.Box(c).FillWidth().Height(32).Margin(10, 0, 0, 0).Border(1, k.Ink).Radius(k.R(8)).Background(k.Paper).
			AlignItems(ui.Center).Justify(ui.Center).Key("bar-away-open").Label(openWord).OnClick(a.open), k.Ink, k.R(8)).Children(func() {
			ui.Text(c, openWord).Font(Mono).FontSize(12).FontWeight(600).TextColor(openCol).NoWrap().Translate(0, -1)
		})
	}), x, y).Key(a.key).Label(a.title + ", " + where)
	if r := card.Bounds(); r.H > 0 && math.Abs(float64(r.H)-b.p4H) > 0.5 {
		b.p4H = float64(r.H)
		c.Invalidate()
	}
	if s.m17BarPressedAway(card, "") {
		s.m17BarClose()
	}
}

// m17AwayLine is zoom-model.ts · lineOf: why it failed, its latest words, its
// turn's title, what was asked, its tail, or nothing said yet.
func (s *Store) m17AwayLine(a FleetAgent) string {
	if f := s.m17.failure[a.ID]; f != nil && f.Why != "" {
		return f.Why
	}
	t := TurnViewOf(s.activityOf(a))
	for _, p := range []*string{latestText(t.Latest), t.Title, t.Ask, t.Tail} {
		if p != nil && jsTrim(*p) != "" {
			return jsTrim(*p)
		}
	}
	return "Nothing said yet."
}

func latestText(l *Latest) *string {
	if l == nil {
		return nil
	}
	return &l.Text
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
	card := At(ui.Column(c).Width(p4ItemCardW).ZIndex(55).Padding(14).Gap(12).Background(k.Card).Radius(k.R(14)).
		Border(1, k.Hair2).Shadow(0, 14, 36, 0, k.shadow(k.Shadow)).Opacity(map[bool]float32{true: 1, false: 0}[cardH > 0]).IgnoreInput(cardH == 0).Children(func() {
		s.p4ItemCard(c, k, it, crew, petControls{
			Open:  func() { s.m17BarClose(); s.m17BarGoTo("item", art.ID, b.Away) },
			Close: s.m17BarClose,
		}, func(id string) { s.m17BarClose(); s.openFull(id) }, since, p4ItemCardW-30)
	}), x, y).Key("bar-item-" + art.ID).Label(art.Title)
	if r := card.Bounds(); r.H > 0 && math.Abs(float64(r.H)-b.p4H) > 0.5 {
		b.p4H = float64(r.H)
		c.Invalidate()
	}
	if s.m17BarPressedAway(card, "") {
		s.m17BarClose()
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
