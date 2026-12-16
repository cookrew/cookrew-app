package app

import (
	"math"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// An agent's card, floated over the crew where its face was pressed
// (ShelfCard.tsx, AgentCard.tsx, agent-card.css). It is drawn at the card
// stop's scale (zoom-camera.ts · DESK_CARD_S, 1.4 on a desk) from its own
// 260×244 box: the face in the corner, its name and its state, the latest
// turn (turn-view-model.ts), and the reply box; the × hangs off its corner.

const (
	cardW, cardH = 260.0, 244.0
	cardS        = 1.4 // zoom-camera.ts · DESK_CARD_S
	cardGap      = 10  // ShelfCard.tsx · GAP
	cardEdge     = 8   // ShelfCard.tsx · EDGE
	// The × past the card's right edge and above its top, as drawn (zoom.css · .zv-del at 1.4).
	cardOverRight, cardOverTop = 27.0, 16.0
)

type rect struct{ X, Y, W, H float64 }

// cardSpot is ShelfCard.tsx · shelfCardSpot: under the face, centred on it,
// kept on screen and inside the stage; above it where there is no room
// under, pinned inside the band where there is room on neither side.
func cardSpot(face rect, w, h, vw float64, bandTop, bandBottom float64) (left, top float64) {
	centre := face.X + face.W/2
	left = math.Min(math.Max(cardEdge, centre-w/2), math.Max(cardEdge, vw-w-cardEdge))
	below := face.Y + face.H + cardGap
	above := face.Y - cardGap - h
	lo := bandTop + cardEdge
	hi := bandBottom - cardEdge - h
	switch {
	case below <= hi:
		top = below
	case above >= lo:
		top = above
	default:
		top = math.Min(math.Max(lo, below), math.Max(lo, hi))
	}
	return math.Round(left), math.Round(top)
}

// stateColor is the word under a name (zoom.css · .zv-st and its tones).
func stateColor(k Ink, status string) (ui.Color, int) {
	// zoom.css · .zv-st: the soft ink, working in the ink, done in the seal, waiting in red at 600.
	switch status {
	case "waiting":
		return k.Wait, 600
	case "done":
		return k.SealText, 500
	case "working":
		return k.Ink, 500
	}
	return k.InkSoft, 500
}

// agentCard draws a's card with its top left corner at (x, y) of the stage.
// The stage's own coordinates are passed so the card stays on it.
func (s *Store) agentCard(c *ui.Context, k Ink, a FleetAgent, face rect, stageW, stageH float64) {
	sc := cardScaleFor(stageW)
	w, h := cardW*sc, cardH*sc
	over, overTop := cardOverRight*sc/cardS, cardOverTop*sc/cardS
	// The stage band: under the header (the stage's own 0) and above its foot.
	x, y := cardSpot(face, w+over, h, stageW, overTop, stageH)
	s.agentCardScaled(c, k, nameAtCard, a, x, y, sc, nil)
}

// cardPhoneMargin is zoom-camera.ts · PHONE_MARGIN: what a phone keeps clear at each side.
const cardPhoneMargin = 12.0

// cardScaleFor is the card's scale on a stage vw wide: the desk's 1.4, or on a phone what
// keeps the card and the × over its corner on screen (zoom-camera.ts · cardScaleIn). Owner
// 12-09, S24 (384 wide): at 1.4 the card and its × were 391 and the × ran off the edge.
func cardScaleFor(vw float64) float64 {
	fit := (vw - 2*cardPhoneMargin) / (cardW + cardOverRight/cardS)
	return math.Min(cardS, fit)
}

// agentCardAt draws a's card with its top left corner at (x, y); host is
// where it stands, for its name's field (name_edit.go · nameAt…). It returns the card.
func (s *Store) agentCardAt(c *ui.Context, k Ink, host string, a FleetAgent, x, y float64) ui.Element {
	return s.agentCardScaled(c, k, host, a, x, y, cardS, nil)
}

// cardFaceK is the card's face against the crew's 64: 0.45 (owner 12-10: smaller), where the
// renderer's card has 0.62 (zoom.css · .cr-pet-card-face) — its parity tests set that back.
var cardFaceK = 0.45

// agentCardScaled is AgentCard at sc times its 260×244 (the crew's and bar's 1.4; a pet's 1);
// open is its onOpen (nil: the agent's full view). It returns the card.
func (s *Store) agentCardScaled(c *ui.Context, k Ink, host string, a FleetAgent, x, y, sc float64, open func()) ui.Element {
	if open == nil {
		open = func() { s.openFull(a.ID) }
	}
	w, h := cardW*sc, cardH*sc
	L := func(v float64) float32 { return float32(v * sc) }
	status := s.statusOf(a)
	turn := TurnViewOf(s.activityOf(a))
	if sent, ok := s.sent[a.ID]; ok {
		if left := sentShown - time.Since(sent.at); left > 0 {
			turn = TurnView{Ask: ptr(sent.text), Tools: []string{}, Latest: &Latest{Text: "", Tone: "sent"}}
			c.After(left)
		} else {
			delete(s.sent, a.ID)
		}
	}
	cardEl := At(ui.Box(c).Size(float32(w), float32(h)).ZIndex(50).Children(func() {
		ui.Box(c).Fill().Background(k.GlassCard()).Radius(k.R(L(14))).Border(1, k.Hair2).Shadow(0, 14, 36, 0, k.shadow(k.Shadow))
		// The face, in its corner: the crew's at cardFaceK, centred where the renderer's 0.62 stood.
		fk := cardFaceK
		cardFace := tapFeel(At(ui.Box(c).Size(L(64*fk), L(64*fk)).Radius(k.R(L(32*fk))).Background(k.Paper).Children(func() {
			s.agentFace(c, k, a.ID, a.Harness, status, a.Orch, L(64*fk), weightFor(L(64*fk)))
		}), 15.15*sc, (15.15+(64*0.62-64*fk)/2)*sc).Key("card-face").Label("Open "+a.Name+" in full").OnClick(open), k.Ink, k.R(L(32*fk)))
		if s.agentTakesDrops(cardFace, a.ID, a.Name) {
			cardFace.Border(L(2), k.Gold)
		}
		// Its name and its state; its field or refusal over the card's words (name-edit.css · .zv-m:has(.cr-name-error)).
		who := ui.Column(c)
		if s.nameOpen(a.ID, host) {
			who.ZIndex(5)
		}
		At(who.Children(func() {
			// Its name renames on a double-click, as the crew's does (name_edit.go).
			s.nameHostWith(c, k, host, a.ID, a.Name, nameLook{k.face(), L(15), 600, k.Ink, L(180)}, nil, func(shown string) ui.Element {
				return ui.Text(c, shown).Font(k.face()).FontSize(L(15)).FontWeight(600).LineHeight(1.2).TextColor(k.Ink).NoWrap()
			})
			col, weight := stateColor(k, status)
			// Parked on its subagents, or watching through a monitor (AgentCard.tsx · useAgentWord).
			word, tone := s.shownWord(a.ID, status, StatusWord(status))
			col = toneColor(k, tone, col)
			// A card that cannot start says so over its state (zoom-model.ts · failureWord).
			if f := s.m17FailureOf(a); f != nil {
				word = map[bool]string{true: "could not start", false: "stopped"}[f.Blocked]
			}
			ui.Text(c, Caps(word)).Font(Mono).FontSize(L(10)).FontWeight(weight).LetterSpacing(L(1.2)).
				LineHeight(1.2).TextColor(col).SingleLine().MaxWidth(L(180)).Margin(L(2.2), 0, 0, 0)
		}), (15.15+64*fk+10.17)*sc, 9.2*sc)
		if card := s.itemCard(a.ID); card != nil && card.Cwd != "" {
			At(ui.Row(c).Width(L(230)).Height(L(20)).AlignItems(ui.Center).Gap(5).Children(func() {
				gitChip(c, k, card.Git)
			}), 15*sc, 48*sc)
		} else {
			// The canvas card is read after the crew: its row's place is kept (steady.go).
			steadyGap(c)
		}
		// Its pages, up to three, under the words (AgentCardPlate · CARD_POSE.thumb).
		thumbs := s.p4AgentThumbs(a)
		p4CardThumbs(c, k, L, thumbs, func(id string) { s.m17BarClose(); s.openItem(id) })
		// What unfolds: the latest words, unless it works or was just answered (CardBody.tsx · wordsOf).
		words := ""
		if turn.Latest != nil && turn.Latest.Tone != "working" && turn.Latest.Tone != "sent" {
			words = turn.Latest.Text
			if turn.Latest.Full != "" {
				words = turn.Latest.Full
			}
		}
		// The latest turn: its title, what was asked, the last tool, and where it is now.
		// Keyed: the thumbs before them come 0 to 3 as the pages are read (steady.go).
		At(ui.Box(c.Key("card-words")).Width(L(228)).Children(func() {
			s.p4CardBody(c, k, L, a.ID, words, len(thumbs) == 0, func() {
				// Why it cannot start, or what the service refused, in place of the latest (m17_failure.go).
				if _, sending := s.sent[a.ID]; !sending && s.m17CardLatest(c, k, L, L(228), a) {
					return
				}
				line := func(lead string, leadColor ui.Color, text string, color ui.Color, weight int) {
					// The line's room is the column's less its lead, given outright, so the
					// text ends in an ellipsis rather than running past the card.
					room := L(228)
					ui.Row(c).Width(room).Height(L(16)).Gap(L(5.5)).AlignItems(ui.Center).Children(func() {
						if lead != "" {
							lw, _ := c.MeasureText(0, ui.Span{Text: lead, Font: Mono, Size: L(11.5), Weight: 600})
							ui.Text(c, lead).Font(Mono).FontSize(L(11.5)).FontWeight(600).TextColor(leadColor).NoWrap().Width(lw + 1)
							room -= lw + 1 + L(5.5)
						}
						ui.Text(c, text).Font(Mono).FontSize(L(11.5)).FontWeight(weight).TextColor(color).SingleLine().Width(room)
					})
				}
				if turn.Title != nil {
					line("", k.Ink, *turn.Title, k.Ink, 600)
				}
				if turn.Ask != nil {
					line("You:", k.SealText, *turn.Ask, k.InkSoft, 400)
				}
				if n := len(turn.Tools); n > 0 {
					line("›_", k.Seal, turn.Tools[n-1], k.InkSoft, 400)
				}
				switch {
				case turn.Latest != nil && turn.Latest.Tone == "sent":
					// Only what was sent (quick-reply.tsx · CardWords).
				case turn.Latest == nil && turn.Tail != nil:
					line("", k.Ink, *turn.Tail, k.Ink, 400)
				case turn.Latest == nil && turn.Title == nil && turn.Ask == nil:
					reply := "Ready"
					if a.Reply != nil && *a.Reply != "" {
						reply = firstLine(*a.Reply)
					}
					line("", k.Ink, reply, k.Ink, 400)
				case turn.Latest == nil:
					line("", k.Ink, "Ready", k.Ink, 400)
				case turn.Latest.Tone == "working":
					nowLine(c, k, L, turn.Latest.Text, k.SealText, 400)
				case turn.Latest.Tone == "waiting":
					nowLine(c, k, L, turn.Latest.Text, k.Wait, 600)
				default:
					body := turn.Latest.Text
					if turn.Latest.Full != "" {
						body = turn.Latest.Full
					}
					// At Chrome's own 16px pitch, line by line (p4Lines).
					p4Lines(c, strings.TrimRight(body, "\n"), ui.Span{Font: Mono, Size: L(11.5), Color: k.Ink}, L(228), L(16), 0)
				}
			})
		}), 17*sc, 67*sc)
		// The reply box: Enter or the arrow sends (quick-reply.tsx).
		s.replyBox(c, k, a, L, 228, 17*sc, 205*sc)
		// The bar's card: ✓ and – just left of the corner's ×, as round as it (owner 12-05).
		if r := m17LocalReason(a); host == nameAtBar && r != nil {
			look := m17ButtonLook{size: L(22), radius: L(11), font: L(13), edged: true}
			At(ui.Row(c).Gap(float32(m17ButtonGap*sc)).Children(func() { s.m17HitlButtons(c, k, r, look) }),
				w-4.2-2*(22+m17ButtonGap)*sc, -15.4)
		}
		// The × that removes the agent hangs off the corner (the app's confirm asks first);
		// not on a card the devices stop popped for another workspace's agent (pickCard: no onDelete).
		if !s.inOpenWorkspace(a.ID) {
			return
		}
		tapFeel(At(ui.Box(c).Size(L(22), L(22)).Radius(k.R(L(11))).Background(k.Card).Border(1, k.Hair2).
			AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(L(13)).TextColor(k.Muted)
		}), w-4.2, -15.4).Key("card-del").Label("Remove "+a.Name).OnClick(func() { s.closing, s.closeErr = a.ID, "" }), k.Ink, k.R(L(11)))
	}), x, y).Key("card-" + a.ID).Label(a.Name + "'s card")
	s.cardMenuPress(cardEl, a.ID)
	return cardEl
}

// replyBox is the card's quick reply (quick-reply.tsx · QuickReply), wide units of the
// card's drawing at L's scale, its top left at (x, y): the agent's own draft, Enter or the
// arrow sends, a picture pasted or dropped goes into the draft. The keys put the caret in
// it (agent_keys.go · akReplyBox). The floating card's and a workspace tile's card's.
func (s *Store) replyBox(c *ui.Context, k Ink, a FleetAgent, L func(float64) float32, wide, x, y float64) {
	draft := s.draftOf(a.ID)
	reply := At(ui.Row(c.Key("card-reply")).Size(L(wide), L(30)).Padding(0, L(3), 0, L(10)).AlignItems(ui.Center).Background(k.Paper).Radius(k.R(L(8))).
		InsetShadow(0, 0, 0, 1.5, k.Hair2).Children(func() {
		hint := "Reply to " + a.Name + "…"
		if f := s.m17.failure[a.ID]; f != nil && f.Blocked && a.Phase == "offline" {
			hint = a.Name + " could not start"
		}
		in := imeTextInputBase(c.Key("reply-"+a.ID), draft).Placeholder(hint).Font(Mono).FontSize(L(11)).
			TextColor(k.Ink).PlaceholderColor(k.Muted).CaretColor(k.Ink).Width(L(wide) - L(13) - L(24) - L(4)).
			Label("Quick reply to " + a.Name)
		if in.Submitted() {
			s.sendReply(a.ID)
		}
		s.akReplyBox(in, a.ID, *draft)
		// quick-reply.tsx · usePromptAttach: a picture pasted here goes into this agent's draft.
		in.OnPaste(func(string) bool { return s.takeClipboardPictures(c.Services(), a.ID) })
		ready := *draft != ""
		bg, fg := k.Paper2, k.Dim
		if ready {
			bg, fg = k.Ink, k.Paper
		}
		send := ui.Box(c).Size(L(24), L(24)).Radius(k.R(L(6))).Background(bg).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			// No ➜ in JetBrains Mono: each side falls back, and MyGo centres the
			// fallback's advance, wider than its ink — 6 left and 1 low at 1.4.
			ui.Text(c, "➜").Font(Mono).FontSize(L(12)).TextColor(fg).Translate(L(4.3), L(-0.7))
		}).Key("send-" + a.ID).Label("Send")
		if ww, _ := c.Size(); p6Narrow(float64(ww)) {
			// One press: the keyboard's dismissal moves the card before a release lands (owner 12-10).
			if send.PressedInside() {
				s.sendReply(a.ID)
			}
		} else {
			tapFeel(send.OnClick(func() { s.sendReply(a.ID) }), k.Ink, k.R(L(6)))
		}
	}), x, y)
	if files := reply.DroppedFiles(); files != nil {
		s.p1CardDropped(a.ID, files)
	}
}

func nowLine(c *ui.Context, k Ink, L func(float64) float32, text string, color ui.Color, weight int) {
	ui.Row(c).Width(L(228)).Height(L(16)).Gap(L(5.5)).AlignItems(ui.Center).Children(func() {
		ui.Box(c).Size(L(6), L(6)).Radius(k.R(L(3))).Background(color)
		ui.Text(c, text).Font(Mono).FontSize(L(11.5)).FontWeight(weight).TextColor(color).SingleLine().Width(L(228) - L(6) - L(5.5))
	})
}

// activityOf is an agent's turn, when its terminal reported one.
func (s *Store) activityOf(a FleetAgent) *Activity {
	if act, ok := s.Activity[a.ID]; ok {
		return &act
	}
	// No report yet: what the feed knows, read as a turn (task asked, status, reply).
	if a.Task == nil && a.Reply == nil {
		return nil
	}
	act := &Activity{TerminalID: a.ID, Agent: true, Phase: a.Phase, Prompt: a.Task, Reply: a.Reply}
	if a.Status != nil {
		act.Glance = &Glance{Status: a.Status}
	}
	if a.Phase == "waiting" && a.Reply != nil {
		act.Glance = &Glance{Message: a.Reply}
	}
	return act
}

// inOpenWorkspace: agent id is on the crew of the workspace open here.
func (s *Store) inOpenWorkspace(id string) bool {
	if ws := s.openWorkspace(); ws != nil {
		for _, a := range ws.Agents {
			if a.ID == id {
				return true
			}
		}
	}
	return false
}
