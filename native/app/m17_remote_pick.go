package app

import (
	"context"
	"math"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// M17 · zoom/RemotePickCard.tsx (and DevicesPickCard.tsx): AN AGENT OF ANOTHER
// MACHINE, POPPED ON THE DEVICES STOP. The same card as this machine's — its
// face, its name and state, the latest words, its browsers and notes, its menu
// and a reply box — read from that machine for as long as it is up, and its
// words sent as that machine's own box sends them. What differs is only where
// the words come from and go.

// m17RemotePollMs is use-remote-machine.ts · REMOTE_CARDS_MS.
const m17RemotePollMs = 3000 * time.Millisecond

// m17RemotePick is the open card of another machine's agent.
type m17RemotePick struct {
	MachineID string
	AgentID   string
	// WorkspaceID is the workspace it is in, on that machine ("" until read).
	WorkspaceID string
	face        rect
	hasFace     bool
	// cards is what that machine last answered; at is when.
	cards *RemoteCards
	at    time.Time
	at2   time.Time // when the frame last asked (the poll's own clock)

	asking bool
	// draft is the box's words here; sent what was last sent and when.
	draft  string
	sent   string
	sentAt time.Time
	note   string
	noteAt time.Time
	busy   bool // the reply in flight (RemotePickCard.tsx · inFlight)
	// underBusy is Stop's or the menu's send in flight, apart from the reply's
	// (RemotePickCard.tsx · PickUnder's deliver keeps its own busy): Stop pressed
	// as a reply goes is not swallowed.
	underBusy bool
	gen       uint64
	// p4Under is how far what hangs under the card (Stop, or its menu) reaches
	// past its foot, as the last frame laid it out; p4Placed: measured once.
	p4Under  float64
	p4Placed bool
	// rows filled: the menu's row picked, and the menu it was picked on.
	filled    int
	filledSig string
	filledAt  time.Time
}

func (s *Store) m17Calls() (source.MachineCalls, bool) {
	c, ok := s.src.(source.MachineCalls)
	return c, ok
}

// m17OpenRemote pops another machine's agent (a face on its screen, devices stop).
func (s *Store) m17OpenRemote(machineID, workspaceID, agentID string, face rect, hasFace bool) {
	s.m17.ensure()
	if p := s.m17.remote; p != nil && p.MachineID == machineID && p.AgentID == agentID {
		// The second tap goes into that machine (BarGroups.tsx · openRemoteFace), where
		// this app can enter one; a desktop without that door closes the card.
		s.m17.remote = nil
		s.enterMachine(machineID)
		return
	}
	s.m17.remote = &m17RemotePick{MachineID: machineID, AgentID: agentID, WorkspaceID: workspaceID, face: face, hasFace: hasFace, filled: -1}
	s.m17PickRead()
}

// m17RemoteRead asks that machine for the crew and keeps the answer.
func (s *Store) m17PickRead() {
	p := s.m17.remote
	if p == nil {
		return
	}
	calls, ok := s.m17Calls()
	if !ok {
		return
	}
	p.gen++
	gen, machine := p.gen, p.MachineID
	// Its workspace's whole crew, with this card's whole reply (cardsRoute).
	route := "api/watch/cards?cards=0"
	if p.WorkspaceID != "" {
		route = "api/watch/cards?workspace=" + encodeURIComponent(p.WorkspaceID) + "&full=" + encodeURIComponent(p.AgentID)
	}
	p.asking = true
	s.wakeAfter(m17RemotePollMs)
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		a := calls.CallMachine(ctx, machine, "GET", route, nil)
		var cards *RemoteCards
		if a.Status == 200 && len(a.Body) > 0 {
			cards = parseRemoteCards(a.Body)
		}
		s.update(func() {
			q := s.m17.remote
			if q == nil || q.gen != gen {
				return
			}
			q.asking = false
			if cards != nil {
				q.cards, q.at = cards, time.Now()
				// The crew names the workspace it is in: the next read asks for it.
				for _, card := range cards.Cards {
					if card.ID == q.AgentID && card.Workspace.ID != "" {
						q.WorkspaceID = card.Workspace.ID
					}
				}
			}
		})
	}()
}

// m17RemoteCard is the picked agent's card from the last answer.
func (p *m17RemotePick) card() *RemoteCard {
	if p == nil || p.cards == nil {
		return nil
	}
	for i := range p.cards.Cards {
		if p.cards.Cards[i].ID == p.AgentID {
			return &p.cards.Cards[i]
		}
	}
	return nil
}

// m17RemoteSend is callRemote + sendRefusal: why it did not land, or "".
func (s *Store) m17RemoteSend(call m17CardCall, under bool, done func(ok bool)) {
	calls, ok := s.m17Calls()
	p := s.m17.remote
	lane := func(q *m17RemotePick) *bool {
		if under {
			return &q.underBusy
		}
		return &q.busy
	}
	if !ok || p == nil || *lane(p) {
		return
	}
	*lane(p) = true
	machine, gen := p.MachineID, p.gen
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		a := calls.CallMachine(ctx, machine, "POST", call.Route, call.Body)
		refusal := m17SendRefusal(a.Status, a.Body, s.m17MachineName(machine))
		okNow := refusal == nil
		s.update(func() {
			q := s.m17.remote
			if q == nil || q.gen != gen {
				return
			}
			*lane(q) = false
			if refusal != nil {
				q.note, q.noteAt = *refusal, time.Now()
			}
			if done != nil {
				done(okNow)
			}
		})
		s.update(func() { s.m17PickRead() })
	}()
}

func (s *Store) m17MachineName(id string) string {
	for _, m := range s.Machines {
		if m.ID == id {
			if m.Name != "" {
				return m.Name
			}
			return m.ID
		}
	}
	return id
}

// m17RemoteCardView draws the card over the devices stop, and what hangs under it.
func (s *Store) m17RemoteCardView(c *ui.Context, k Ink, w, h float64) {
	p := s.m17.remote
	if p == nil || s.stop != StopDevices || s.full != "" || s.item != "" {
		s.m17.remote = nil
		return
	}
	// Again every few seconds while the card is up (use-remote-machine.ts · REMOTE_CARDS_MS).
	if !p.asking && time.Since(p.at2) >= m17RemotePollMs {
		p.at2 = time.Now()
		s.m17PickRead()
	}
	card := p.card()
	name := p.AgentID
	if card != nil {
		name = card.Name
	}
	machine := s.m17MachineName(p.MachineID)
	face := p.face
	if !p.hasFace {
		face = rect{w / 2, h / 2, 2, 0}
	}
	choice := (*RemoteChoice)(nil)
	if card != nil && card.Choice != nil {
		choice = card.Choice
	}
	// At the card stop's scale for the view it floats over (DevicesPickCard.tsx,
	// ZoomView · CardScaleContext: zoom-camera.ts · cardStopScale): 1.4 on a desk
	// with room, less where the card would not fit.
	sc := cardStopScale(w, h, w <= p6NarrowW)
	cw, ch := cardW*sc, cardH*sc
	// ShelfCard.tsx · useFloatSpot: under the face if the card and what hangs
	// under it fit in the stage, else above; measured, so laid out unseen first.
	x, y := p4RemoteSpot(face, cw, ch, p.p4Under, w, h)
	L := func(v float64) float32 { return float32(v * sc) }
	status := "offline"
	if card != nil {
		status = card.Status
	}
	shown := p.p4Placed
	frame := At(ui.Box(c).Size(L(cardW), L(cardH)).ZIndex(55).Opacity(map[bool]float32{true: 1, false: 0}[shown]).IgnoreInput(!shown).Children(func() {
		s.p4RemotePlate(c, k, L, p, card, name, machine, status)
	}), x, y).Key("rm-card").Label(name + "'s card on " + machine)
	// Under it: the menu it waits on (answered there), or Stop while it works.
	var hang ui.Element
	if choice != nil {
		hang = s.m17RemoteMenu(c, k, L, p, card, choice, x, y)
		hang.Opacity(map[bool]float32{true: 1, false: 0}[shown])
	} else if card != nil && card.Status == "working" {
		// devices-agents.css · .zv-pick-under: inside the card's 1px rule, 8 under it, at the card's scale.
		hang = At(tapFeel(p4PickStop(c, k, L, "Stop "+name).Opacity(map[bool]float32{true: 1, false: 0}[shown]).OnClick(func() {
			call := m17StopCall(p.AgentID)
			s.m17RemoteSend(call, true, nil)
		}), k.Ink, 0), x+float64(L(1)), y+float64(L(cardH-1+8)))
	}
	under := 0.0
	if hang.Valid() {
		// useFloatSpot: how far it reaches past the card's foot, both read off the
		// last frame in the window's coordinates.
		if r, f := hang.Bounds(), frame.Bounds(); r.H > 0 && f.H > 0 {
			under = math.Max(0, math.Ceil(float64((r.Y+r.H)-(f.Y+f.H))))
		}
	}
	if r := frame.Bounds(); r.H > 0 && (!shown || math.Abs(under-p.p4Under) > 0.5) {
		p.p4Under, p.p4Placed = under, true
		c.Invalidate()
	}
}

// p4FullLine is agent-card.css · .ag-full.waiting: the words in full, the
// dot floated at the first line's start (an inline object keeps its room on
// that line alone, so the next ones run back under it).
func p4FullLine(c *ui.Context, k Ink, L func(float64) float32, text string, col ui.Color, weight int) {
	ui.Box(c).Width(L(228)).Children(func() {
		ui.RichText(c,
			ui.Span{Text: "\uFFFC", ObjectWidth: L(12), ObjectHeight: L(6)},
			ui.Span{Text: text, Font: Mono, Size: L(11.5), Weight: weight, Color: col},
		).LineHeight(1.39).Width(L(228)).Wrap()
		ui.Box(c).Absolute().Left(0).Top(L(5)).Size(L(6), L(6)).Radius(k.R(L(3))).Background(col)
	})
}

// m17OpenRemoteAt goes into that machine (ZoomView.tsx · openRemote), for
// its agent in full or one of its pages: the way in (OpenMachine) takes the
// machine; where to land inside it is that machine's own first view.
func (s *Store) m17OpenRemoteAt(p *m17RemotePick) {
	s.m17.remote = nil
	s.enterMachine(p.MachineID)
}

// m17OpenRemoteItem is a page tapped on the card: into its machine.
func (s *Store) m17OpenRemoteItem(p *m17RemotePick, _ string) { s.m17OpenRemoteAt(p) }

// p4RemoteSpot is where the picked card stands: shelfCardSpot over the
// stage (ShelfCard.tsx), its height with what hangs under it.
func p4RemoteSpot(face rect, cw, ch, under, stageW, stageH float64) (float64, float64) {
	return cardSpot(face, cw, ch+under, stageW, 0, stageH)
}

// p4PickStop is .zv-pick-stop: a pill on the card's paper, hair-ringed,
// lifted, its words 11px mono — all at the card's scale.
func p4PickStop(c *ui.Context, k Ink, L func(float64) float32, label string) ui.Element {
	// Over the bar, as the card it hangs from is (a portal on the page's top).
	return ui.Row(c).ZIndex(56).Padding(L(6), L(12)).Radius(k.R(L(30))).Background(k.Card).Border(L(1), k.Hair2).Shadow(0, L(4), L(14), 0, k.shadow(k.Shadow)).
		AlignItems(ui.Center).Label(label).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(L(11)).LineHeight(1.2).LetterSpacing(L(0.44)).TextColor(k.Ink).NoWrap().Height(L(11*1.2)).Translate(0, -2)
	})
}

// p4RemotePlate is AgentCard.tsx · AgentCardPlate for another machine's
// agent (RemotePickCard.tsx): its face in its own state, its name as words,
// its word in its state's colour, what it says now, its pages, the box.
func (s *Store) p4RemotePlate(c *ui.Context, k Ink, L func(float64) float32, p *m17RemotePick, card *RemoteCard, name, machine, status string) {
	ui.Box(c).Fill().Background(k.Card).Radius(k.R(L(14))).Border(1, k.Hair2).Shadow(0, 14, 36, 0, k.shadow(k.Shadow))
	tapFeel(At(ui.Box(c).Size(L(64*0.62), L(64*0.62)).Radius(k.R(L(32*0.62))).Background(k.Paper).Children(func() {
		s.inkFace(c, FaceOf(p.AgentID, HarnessOf(m17PresetOf(card)), status, m17OrchOf(card), weightFor(L(64*0.62))), L(64*0.62), status)
	}), float64(L(15.15)), float64(L(15.15))).Key("rm-face").Label("Open "+name+" in full").OnClick(func() { s.m17OpenRemoteAt(p) }), k.Ink, k.R(L(32*0.62)))
	At(ui.Column(c).Children(func() {
		ui.Text(c, name).Font(k.face()).FontSize(L(15)).FontWeight(600).LineHeight(1.2).TextColor(k.Ink).NoWrap().Tooltip(name + " on " + machine)
		col, weight := stateColor(k, status)
		ui.Text(c, Caps(m17RemoteWord(card, status))).Font(Mono).FontSize(L(10)).FontWeight(weight).LetterSpacing(L(1.2)).
			LineHeight(1.2).TextColor(col).NoWrap().Margin(L(2.2), 0, 0, 0)
	}), float64(L(65)), float64(L(9.2)))
	// What it says now (remote-machine.ts · remoteAgentView: the card's words).
	At(ui.Column(c).Width(L(228)).Children(func() {
		if p.sent != "" && time.Since(p.sentAt) < 4*time.Second {
			ui.Text(c, "You: "+p.sent).Font(Mono).FontSize(L(11.5)).TextColor(k.InkSoft).Wrap().MaxLines(2)
			return
		}
		switch {
		case card != nil && card.Words != nil && jsTrim(card.Words.Text) != "" && card.Words.Tone == "working":
			nowLine(c, k, L, card.Words.Text, k.SealText, 400)
		case card != nil && card.Words != nil && jsTrim(card.Words.Text) != "" && card.Words.Tone == "waiting":
			p4FullLine(c, k, L, card.Words.Text, k.Wait, 600)
		case card != nil && card.Words != nil && jsTrim(card.Words.Text) != "":
			body := card.Words.Text
			if card.Words.Full != nil && *card.Words.Full != "" {
				body = *card.Words.Full
			}
			ui.Text(c, body).Font(Mono).FontSize(L(11.5)).LineHeight(1.39).TextColor(k.Ink).Wrap().MaxLines(5)
		case p.asking && card == nil:
			ui.Text(c, "Asking "+machine+"…").Font(Mono).FontSize(L(11.5)).TextColor(k.Ink).SingleLine()
		case card == nil:
			ui.Text(c, machine+" isn’t answering.").Font(Mono).FontSize(L(11.5)).TextColor(k.Ink).SingleLine()
		default:
			ui.Text(c, "Ready").Font(Mono).FontSize(L(11.5)).TextColor(k.Ink).SingleLine()
		}
		if p.note != "" && time.Since(p.noteAt) < 4*time.Second {
			ui.Text(c, p.note).Font(Mono).FontSize(L(10)).TextColor(k.Wait).Wrap().MaxLines(2)
		}
	}), float64(L(17)), float64(L(67)))
	// Its pages: into that machine, at the one tapped.
	if card != nil {
		var thumbs []p4Thumb
		for _, it := range card.Items {
			thumbs = append(thumbs, p4Thumb{ID: it.ID, Kind: it.Kind, Title: it.Title, Host: it.Host, Tint: it.Tint, Initial: it.Initial})
		}
		p4CardThumbs(c, k, L, thumbs, func(id string) { s.m17OpenRemoteItem(p, id) })
	}
	// The reply box: its words go to that machine.
	ready := p.draft != ""
	// Keyed: the pages before it come with the card's answer (steady.go).
	At(ui.Row(c.Key("rm-reply-row")).Size(L(228), L(30)).Padding(0, L(3), 0, L(10)).AlignItems(ui.Center).Background(k.Paper).Radius(k.R(L(8))).
		InsetShadow(0, 0, 0, 1.5, k.Hair2).Children(func() {
		in := imeTextInputBase(c.Key("rm-reply"), &p.draft).Placeholder("Reply to " + name + "…").Font(Mono).FontSize(L(11))
		in.TextColor(k.Ink).PlaceholderColor(k.Muted).CaretColor(k.Ink).Width(L(228) - L(13) - L(24) - L(4))
		in.Label("Quick reply to " + name)
		if in.Submitted() {
			s.m17RemoteReply()
		}
		s.akReplyBox(in, remoteBox, p.draft)
		bg, fg := k.Paper2, k.Dim
		if ready {
			bg, fg = k.Ink, k.Paper
		}
		tapFeel(ui.Box(c).Size(L(24), L(24)).Radius(k.R(L(6))).Background(bg).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "➜").Font(Mono).FontSize(L(12)).TextColor(fg)
		}).Key("rm-send").Label("Send").OnClick(s.m17RemoteReply), k.Ink, k.R(L(6)))
	}), float64(L(17)), float64(L(205)))
}

func m17PresetOf(c *RemoteCard) string {
	if c == nil {
		return ""
	}
	return c.Preset
}

func m17OrchOf(c *RemoteCard) bool { return c != nil && c.Orch }

// m17RemoteWord is the card's word: that machine's own, else its state's.
func m17RemoteWord(c *RemoteCard, status string) string {
	if c != nil && c.Word != "" {
		return c.Word
	}
	return StatusWord(status)
}

// m17RemoteMenu is the menu a remote agent waits on, its rows answered there.
func (s *Store) m17RemoteMenu(c *ui.Context, k Ink, L func(float64) float32, p *m17RemotePick, card *RemoteCard, choice *RemoteChoice, x, y float64) ui.Element {
	filled := noneSent
	if p.filledSig == choiceSig(&choice.WaitChoice) && time.Since(p.filledAt) < 2400*time.Millisecond {
		filled = p.filled
	}
	v := &waitView{choice: &choice.WaitChoice, sent: filled}
	// devices-agents.css · .zv-pick-menu + remote-machine.css · .rm-menu: inside
	// the card's rule, 8 under it and 12 more, as wide as the card, ringed in
	// the wait red, at the card's scale; past 320 it scrolls.
	menu := ui.Column(c).Width(L(cardW-2)).ZIndex(56).Padding(L(10)).Radius(k.R(L(12))).Background(k.Card).
		Shadow(0, L(8), L(22), 0, k.shadow(k.Shadow))
	// Its words are set on the card's own grid (p4Frame): the menu stands a whole
	// number of the card's pixels under its corner, so its top is on that grid.
	if r := menu.LayoutBounds(); r.H > 0 {
		p4Frame.on, p4Frame.y, p4Frame.s = true, r.Y, L(1)
		defer func() { p4Frame.on = false }()
	}
	menu.Children(func() {
		ui.Scroll(c).MaxHeight(L(320 - 20)).Children(func() {
			ui.Column(c).FillWidth().Children(func() {
				p4Lines(c, choice.Question, ui.Span{Font: k.face(), Size: L(15), Weight: 600, Color: k.Ink}, L(cardW-2-20), L(15*1.35), 1).Margin(0, 0, L(8), 0)
				ui.Column(c).FillWidth().Gap(L(5)).Children(func() {
					for i := range choice.Options {
						index := i
						row := waitRowLook(c, k, L, v, i, false)
						if filled != noneSent {
							continue
						}
						tapFeel(row.Key("rm-row-"+itoa(i)).OnClick(func() {
							act := map[string]any{"kind": "row", "index": index}
							if isAt(choice.EscIndex, index) {
								act = map[string]any{"kind": "esc"}
							}
							if q := s.m17.remote; q == nil || q.underBusy {
								return // answer(): one send at a time, and no row marked for one that will not go
							}
							if !staysOpen(choice.option(index)) {
								q := s.m17.remote
								q.filled, q.filledSig, q.filledAt = index, choiceSig(&choice.WaitChoice), time.Now()
							}
							s.m17RemoteSend(m17MenuCall(p.AgentID, choice, act), true, nil)
						}), k.Ink, k.R(L(9)))
					}
				})
			})
		})
	})
	// Its ring in the wait red: a path, so the 1.5 CSS px at the card's scale fall
	// on Chrome's own pixels (an inset fill takes two of them).
	return At(p4Ring(menu, L(12), L(1.5), 0, k.Wait), x+float64(L(1)), y+float64(L(cardH-1+8+12)))
}

// m17RemoteReply sends the box's words there (replyCall: words to the agent, or
// into the menu's row for words; a menu with no such row takes none).
func (s *Store) m17RemoteReply() {
	p := s.m17.remote
	if p == nil {
		return
	}
	card := p.card()
	var choice *RemoteChoice
	if card != nil {
		choice = card.Choice
	}
	text := jsTrim(p.draft)
	if text == "" || p.busy {
		return
	}
	if card == nil {
		machine := s.m17MachineName(p.MachineID)
		if p.asking {
			p.note, p.noteAt = "Asking "+machine+"… Your words are still here.", time.Now()
		} else {
			p.note, p.noteAt = machine+" isn’t answering. Your words are still here.", time.Now()
		}
		return
	}
	call := m17ReplyCall(p.AgentID, choice, text)
	if call == nil {
		name := card.Name
		p.note, p.noteAt = "Answer "+name+"’s menu with its rows.", time.Now()
		return
	}
	sent := text
	s.m17RemoteSend(*call, false, func(ok bool) {
		if !ok {
			return
		}
		p.draft, p.sent, p.sentAt = "", sent, time.Now()
	})
}

// cardStopScale is zoom-camera.ts · cardStopScale: the card stop's scale in a
// view w×h — what of CARD_SEEN (the card, its face's overhang and its name over
// it: 278×256) fits inside the margins, at most 1.4 on a desk (its bar's 72
// taken off) and 1.5 on a phone.
func cardStopScale(w, h float64, narrow bool) float64 {
	const seenW, seenH = 244 + 34, -34 + 244 + 46
	in := func(w, h, margin, max float64) float64 {
		return math.Min(max, math.Min((w-margin*2)/seenW, (h-margin*2)/seenH))
	}
	if narrow {
		return in(w, h, 12, 1.5)
	}
	return in(w, h-72, 16, cardS)
}
