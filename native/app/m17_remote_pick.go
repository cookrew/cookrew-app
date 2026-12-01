package app

import (
	"context"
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
	busy   bool
	gen    uint64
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
		if s.OpenMachine != nil {
			s.m17.remote = nil
			s.OpenMachine(machineID)
			return
		}
		s.m17.remote = nil
		return
	}
	s.m17.remote = &m17RemotePick{MachineID: machineID, AgentID: agentID, WorkspaceID: workspaceID, face: face, hasFace: hasFace, filled: -1}
	s.m17RemoteRead()
}

// m17RemoteRead asks that machine for the crew and keeps the answer.
func (s *Store) m17RemoteRead() {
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
func (s *Store) m17RemoteSend(call m17CardCall, done func(ok bool)) {
	calls, ok := s.m17Calls()
	p := s.m17.remote
	if !ok || p == nil || p.busy {
		return
	}
	p.busy = true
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
			q.busy = false
			if refusal != nil {
				q.note, q.noteAt = *refusal, time.Now()
			}
			if done != nil {
				done(okNow)
			}
		})
		s.update(func() { s.m17RemoteRead() })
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
		s.m17RemoteRead()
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
	under := 0.0
	choice := (*RemoteChoice)(nil)
	if card != nil && card.Choice != nil {
		choice = card.Choice
		under = 180 * cardS
	} else if card != nil && card.Status == "working" {
		under = 60
	}
	cw, ch := cardW*cardS, cardH*cardS
	x, y := m17BarSpot(face, cw, ch+under, w, s.m17BarFloor(h, w), 0)
	L := func(v float64) float32 { return float32(v * cardS) }
	status := "offline"
	if card != nil {
		status = card.Status
	}
	At(ui.Column(c).Size(L(cardW), L(cardH)).ZIndex(55).Background(k.Card).Radius(L(14)).Border(1, k.Hair2).
		Shadow(0, 14, 36, 0, k.Shadow).Children(func() {
		// Its face: that machine's agent in full, there.
		At(ui.Box(c).Size(L(64*0.62), L(64*0.62)).Radius(L(32*0.62)).Background(k.Paper).Children(func() {
			Avatar(c, FaceOf(p.AgentID, m17PresetOf(card), "waiting", m17OrchOf(card), weightFor(L(64*0.62))), L(64*0.62))
		}), 15.15*cardS, 15.15*cardS).Key("rm-face").Label("Open " + name + " in full")
		At(ui.Column(c).Width(L(180)).Children(func() {
			ui.Text(c, name).Font(Serif).FontSize(L(15)).FontWeight(600).TextColor(k.Ink).NoWrap()
			ui.Text(c, Caps(m17RemoteWord(card, status))).Font(Mono).FontSize(L(10)).LetterSpacing(L(1.2)).TextColor(k.Muted).NoWrap()
		}), 65*cardS, 9.2*cardS)
		// Its latest words.
		At(ui.Column(c).Width(L(228)).Children(func() {
			words := "Ready"
			tone := k.Ink
			if card != nil && card.Words != nil && jsTrim(card.Words.Text) != "" {
				words = card.Words.Text
				tone = map[string]ui.Color{"working": k.SealText, "waiting": k.Wait, "done": k.Ink}[card.Words.Tone]
			} else if p.asking && card == nil {
				words = "Asking " + machine + "…"
			} else if card == nil {
				words = machine + " isn’t answering."
			}
			if p.sent != "" && time.Since(p.sentAt) < 4*time.Second {
				ui.Text(c, "You: "+p.sent).Font(Mono).FontSize(L(11.5)).TextColor(k.InkSoft).Wrap().MaxLines(2)
			} else {
				ui.Text(c, words).Font(Mono).FontSize(L(11.5)).LineHeight(1.39).TextColor(tone).Wrap().MaxLines(5)
			}
			if card != nil {
				ui.Row(c).Gap(L(8)).Children(func() {
					ui.Text(c, "▭ "+itoa(card.Browsers)+" ▤ "+itoa(card.Notes)).Font(Mono).FontSize(L(10)).TextColor(k.Muted)
				})
			}
			if p.note != "" && time.Since(p.noteAt) < 4*time.Second {
				ui.Text(c, p.note).Font(Mono).FontSize(L(10)).TextColor(k.Wait).Wrap().MaxLines(2)
			}
		}), 17*cardS, 67*cardS)
		// The reply box: its words go to that machine.
		At(ui.Row(c).Size(L(228), L(30)).Padding(0, L(3), 0, L(10)).AlignItems(ui.Center).Background(k.Paper).Radius(L(8)).
			InsetShadow(0, 0, 0, 1.5, k.Hair2).Children(func() {
			in := ui.TextInputBase(c.Key("rm-reply"), &p.draft).Placeholder("Reply to " + name + "…").Font(Mono).FontSize(L(11))
			in.TextColor(k.Ink).PlaceholderColor(k.Muted).CaretColor(k.Ink).Width(L(228) - L(13) - L(24) - L(4))
			in.Label("Quick reply to " + name)
			if in.Submitted() {
				s.m17RemoteReply()
			}
			ui.Box(c).Size(L(24), L(24)).Radius(L(6)).Background(k.Ink).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, "➜").Font(Mono).FontSize(L(12)).TextColor(k.Paper)
			}).Key("rm-send").Label("Send").OnClick(s.m17RemoteReply)
		}), 17*cardS, 205*cardS)
		xBtn := ui.Text(c, "×").Font(Mono).FontSize(L(13)).TextColor(k.Muted).Key("rm-x").Label("Close " + name + "'s card")
		xBtn.OnClick(func() { s.m17.remote = nil })
	}), x, y).Key("rm-card").Label(name + "'s card on " + machine)
	// Under it: the menu it waits on (answered there), or Stop while it works.
	if choice != nil {
		s.m17RemoteMenu(c, k, L, p, card, choice, x, y+ch, cw)
	} else if card != nil && card.Status == "working" {
		At(ui.Box(c).Width(float32(cw)).Margin(6, 0, 0, 0).Children(func() {
			petCardButton(c, k, "Stop "+name, 0).Label("Stop " + name).OnClick(func() {
				call := m17StopCall(p.AgentID)
				s.m17RemoteSend(call, nil)
			})
		}), x, y+ch)
	}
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
func (s *Store) m17RemoteMenu(c *ui.Context, k Ink, L func(float64) float32, p *m17RemotePick, card *RemoteCard, choice *RemoteChoice, x, y, cw float64) {
	filled := -1
	if p.filledSig == choiceSig(&choice.WaitChoice) && time.Since(p.filledAt) < 2400*time.Millisecond {
		filled = p.filled
	}
	At(ui.Column(c).Width(float32(cw)).ZIndex(55).Margin(6, 0, 0, 0).Padding(10).Gap(6).Background(k.Card).Radius(12).
		Border(1.5, k.Wait).Shadow(0, 10, 28, 0, k.Shadow).Children(func() {
		ui.Text(c, choice.Question).Font(Serif).FontSize(13).FontWeight(600).LineHeight(1.3).TextColor(k.Ink).Wrap().MaxLines(3)
		for i := range choice.Options {
			index := i
			mark := choice.Options[i].Key
			if filled == i {
				mark = "✓"
			}
			row := ui.Row(c).MinHeight(30).Padding(4, 9).Gap(8).AlignItems(ui.Center).Radius(9).Background(k.Paper2).
				Key("rm-row-" + itoa(i)).Label(rowLabel(&choice.WaitChoice, i)).Children(func() {
				ui.Box(c).MinWidth(20).Height(20).Padding(0, 4).Radius(6).Background(k.Hair).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
					ui.Text(c, mark).Font(Mono).FontSize(11).FontWeight(600).TextColor(k.Ink)
				})
				ui.Text(c, choice.Options[i].Label).Font(Sans).FontSize(12).TextColor(k.Ink).Wrap().MaxLines(2)
			})
			row.OnClick(func() {
				index := index
				act := map[string]any{"kind": "row", "index": index}
				if isAt(choice.EscIndex, index) {
					act = map[string]any{"kind": "esc"}
				}
				if !staysOpen(choice.option(index)) {
					q := s.m17.remote
					q.filled, q.filledSig, q.filledAt = index, choiceSig(&choice.WaitChoice), time.Now()
				}
				call := m17MenuCall(p.AgentID, choice, act)
				s.m17RemoteSend(call, nil)
			})
		}
	}), x, y)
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
	s.m17RemoteSend(*call, func(ok bool) {
		if !ok {
			return
		}
		p.draft, p.sent, p.sentAt = "", sent, time.Now()
	})
}
