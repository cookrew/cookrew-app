package app

import (
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// An agent in full (zoom/FullView, stage/StageView.tsx, stage/deck.css,
// zoom/full-views.css): the deck's sheet with the agent's face, name and
// state, its tools, and its terminal; the deck's pager under it, a pip for
// each agent of the crew; the place it was opened from at the top; and the
// prompt at the foot, its words for this agent.

// openFull shows agent id in full; "" leaves it for the crew.
func (s *Store) openFull(id string) {
	if s.full == id {
		return
	}
	if s.term != nil {
		s.term.Close()
		s.term = nil
	}
	if s.chat != nil {
		s.chat.cancel()
		s.chat = nil
	}
	s.full, s.card = id, ""
	if id != "" {
		s.stop = StopAgents
		s.focus = id
	}
}

// fullAgent is the agent shown in full, while it is on the crew.
func (s *Store) fullAgent() (*FleetAgent, []FleetAgent) {
	ws := s.openWorkspace()
	if ws == nil {
		return nil, nil
	}
	for i := range ws.Agents {
		if ws.Agents[i].ID == s.full {
			return &ws.Agents[i], ws.Agents
		}
	}
	return nil, ws.Agents
}

// termOf is the full view's terminal, started on first sight.
func (s *Store) termOf(a *FleetAgent, k Ink) *liveTerm {
	if s.term != nil && s.term.id == a.ID {
		return s.term
	}
	if s.term != nil {
		s.term.Close()
	}
	if s.keys == nil {
		s.keys = make(chan termKeys, 256)
		go runKeys(s.ctx, s.src, s.keys)
	}
	s.term = openTerm(s.ctx, s.src, a.ID, k, s.Skin, s.lastInput[a.ID], s.keys, func() { s.update(func() {}) })
	return s.term
}

const (
	deckInset  = 14.0 // the sheet's room from the stage's edges
	deckFoot   = 104.0
	promptW    = 960.0
	promptFoot = 12.0
)

func (s *Store) stageFull(c *ui.Context, k Ink, w, h float64) {
	a, crew := s.fullAgent()
	if a == nil {
		s.full = "" // closed elsewhere: back to the crew
		return
	}
	status := InkStatus(a.Phase)
	sw, sh := w-2*deckInset, h-deckInset-deckFoot

	if sub := s.frontSub(crew); sub != nil {
		// A subagent in front: its own sheet, read-only (stage/SubagentSheet.tsx).
		s.subagentSheet(c, k, a, *sub, sw, sh)
	} else {
		s.agentSheet(c, k, a, status, sw, sh)
	}
	s.fullWhere(c, k, crew, w, h, sh)
}

// agentSheet is the agent's own sheet: its head, its body and its artifacts.
func (s *Store) agentSheet(c *ui.Context, k Ink, a *FleetAgent, status string, sw, sh float64) {
	f := func(v float64) float32 { return float32(v) }
	// The sheet.
	At(ui.Box(c).Size(f(sw), f(sh)).Background(k.Card).Radius(16).Border(1, k.Hair2).Shadow(0, 14, 40, 0, k.Shadow).Children(func() {
		// Its head: face, name and state, the tools, and the ×.
		face := At(ui.Box(c).Size(46, 46).Children(func() {
			Avatar(c, FaceOf(a.ID, a.Harness, status, a.Orch, weightFor(46)), 46)
		}), 15, 11)
		s.cardMenuPress(face, a.ID)
		At(ui.Column(c).Children(func() {
			// The head's name renames in place (NameHost · menu: ⋯ → Rename lands here too).
			s.nameHostWith(c, k, a.ID, a.Name, nameLook{Serif, 21, 600, k.Ink, f(sw - 73 - 260)}, nil, func(shown string) ui.Element {
				return ui.Text(c, shown).Font(Serif).FontSize(21).FontWeight(600).LetterSpacing(0.21).LineHeight(1.15).TextColor(k.Ink).SingleLine().Width(f(sw - 73 - 260))
			})
			s.stateWord(c, k, a, status)
		}), 73, 10)
		s.fullTools(c, k, a, sw)
		At(ui.Box(c).Size(22, 22).Radius(11).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(14).TextColor(k.Muted)
		}), sw-31, 9).Key("full-del").Label("Remove " + a.Name).OnClick(func() { s.closing, s.closeErr = a.ID, "" })

		// Its body: the transcript (chat, log) or the agent's own terminal (live).
		look := s.lookOf(a)
		aw := s.artsWidth(a)
		At(ui.Box(c).Size(f(sw-14)-aw, f(sh-69)).Radius(12).Clip().Children(func() {
			if look != LookLive {
				if s.term != nil {
					s.term.Close()
					s.term = nil
				}
				s.chatBody(c, k, a, f(sw-14)-aw, f(sh-69))
				return
			}
			t := s.termOf(a, k)
			if t.Err != nil {
				ui.Text(c, "The terminal cannot start here: "+t.Err.Error()).Font(Mono).FontSize(12).TextColor(k.Muted).Wrap().Padding(16)
				return
			}
			t.Scr.View(c.Key("term-"+a.ID), a.Name+"'s terminal")
		}), 7, 66)
		s.agentArtifacts(c, k, a, f(sw-7)-aw, 66, aw, f(sh-69))
		s.monitorsPanel(c, k, a, f(sw))
		s.secretMaker(c, k, a, 74, 54)
	}), deckInset, deckInset).Key("full-sheet")
}

// fullWhere is the place it was opened from, the pager, and the prompt.
func (s *Store) fullWhere(c *ui.Context, k Ink, crew []FleetAgent, w, h, sh float64) {
	a, _ := s.fullAgent()

	// Where it was opened from, at the top (zoom.css · .zv-controls at the full stop).
	At(ui.Row(c).Height(36).Padding(4, 14, 4, 4).Gap(8).AlignItems(ui.Center).Radius(999).Background(k.Card).Opacity(0.9).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.ShadowSm).Children(func() {
		ui.Box(c).Size(28, 28).Radius(14).Background(k.Paper).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "‹").Font(Serif).FontSize(20).FontWeight(600).TextColor(k.Ink).LineHeight(1)
		}).Key("full-back").Label("Back to agents").OnClick(func() { s.openFull("") })
		ui.Text(c, "agents").Font(Serif).FontSize(12).Italic().TextColor(k.InkSoft)
	}), w/2-52.4, 10).Key("full-where")

	// The pager: a pip for each agent, the one in front a pill.
	s.fullPager(c, k, crew, w, deckInset+sh+6)

	// The prompt.
	s.prompt(c, k, a, w, h)
}

// fullTools is the head's tools: the look, a new note, browser or secret of
// this agent's, and its remote desktop.
func (s *Store) fullTools(c *ui.Context, k Ink, a *FleetAgent, sw float64) {
	At(ui.Row(c).Height(28).Gap(6).Children(func() {
		// The look's toggle (transcript-look.ts); a plain shell keeps no record, and has none.
		if !s.recordless(a) {
			look := s.lookOf(a)
			ui.Box(c).Size(48, 28).Radius(6).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, lookLabel[look]).Font(Mono).FontSize(10).LetterSpacing(1.4).TextColor(k.Ink)
			}).Key("full-look").Label("Showing " + look + " — switch to " + nextLook(look)).OnClick(func() { s.look = nextLook(look) })
		}
		tool := func(icon, label string, plus bool) {
			ui.Box(c).Size(30, 28).Radius(6).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				Glyph(c, icon, k.Ink, 13)
				if plus {
					ui.Text(c, "+").Font(Mono).FontSize(9).FontWeight(700).TextColor(k.Seal).Absolute().Left(22.6).Top(-1)
				}
			}).Key("tool-" + icon).Label(label)
		}
		s.makeTool(c, k, a, "note", "fv-note")
		s.makeTool(c, k, a, "browser", "fv-browser")
		s.makeTool(c, k, a, "secret", "fv-secret")
		tool("fv-desk", "Remote desktop", false)
		if _, ok := s.src.(source.Lineage); ok && !s.recordless(a) {
			wallButton(c, k, "Lineage", false, func() { s.openLineage(a.ID) })
		}
	}), sw-233, 20)
}

// fullPager is the deck's pager (deck.css · .cr-deck-pager).
func (s *Store) fullPager(c *ui.Context, k Ink, crew []FleetAgent, w, y float64) {
	deck := s.deckOf(crew)
	at := s.deckAt(deck)
	step := func(d int) {
		if n := len(deck); n > 0 {
			s.goDeck(deck, (at+d+n)%n)
		}
	}
	arrow := func(glyph, label string, d int) {
		ui.Box(c).Size(24, 22).Radius(7).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, glyph).Font(Mono).FontSize(13).TextColor(k.Ink)
		}).Key("pager-" + label).Label(label).OnClick(func() { step(d) })
	}
	dotsW := 8.0
	for _, a := range crew {
		if a.ID == s.full {
			dotsW += 30
		} else {
			dotsW += 20
		}
		dotsW += 12 * float64(len(s.subsOf(a.ID)))
	}
	At(ui.Row(c).Height(30).Gap(6).AlignItems(ui.Center).Children(func() {
		arrow("‹", "Previous", -1)
		ui.Row(c).Height(24).Padding(0, 4).Radius(13).Background(k.Ink.Alpha(0.1)).Children(func() {
			for i, card := range deck {
				if card.kind == "sub" {
					s.subBead(c, k, deck, i, i == at)
					continue
				}
				i, a := i, s.crewAgent(crew, card.id)
				on, st := i == at, InkStatus(a.Phase)
				pw := float32(20)
				if on {
					pw = 30
				}
				ui.Box(c).Size(pw, 24).Draw(func(p *ui.Painter, r ui.Rect) {
					d := ui.Rect{X: r.X + (r.W-8)/2, Y: r.Y + 8, W: 8, H: 8}
					switch {
					case on:
						p.Fill(ui.Rect{X: r.X + 5, Y: d.Y, W: 20, H: 8}, k.Ink, 4)
					case st == "waiting" || st == "failed":
						p.Fill(d, k.Wait, 4)
					case st == "done":
						p.Fill(d, k.Seal, 4)
					case st == "working":
						p.FillConicGradient(d, ui.ConicGradient{Stops: []ui.GradientStop{{Color: k.Wait, At: 0}, {Color: k.Wait, At: 1.0 / 3}, {Color: ui.Transparent, At: 1.0 / 3}, {Color: ui.Transparent, At: 1}}}, 4)
						p.Stroke(ui.Rect{X: d.X + 1.5, Y: d.Y + 1.5, W: 5, H: 5}, k.Card, 2.5, 2.5)
						p.Stroke(ui.Rect{X: d.X + 0.75, Y: d.Y + 0.75, W: 6.5, H: 6.5}, k.Muted, 3.25, 1.5)
					default:
						p.Stroke(ui.Rect{X: d.X + 0.75, Y: d.Y + 0.75, W: 6.5, H: 6.5}, k.Muted, 3.25, 1.5)
					}
				}).Key("pip-" + a.ID).Label(a.Name).OnClick(func() { s.goDeck(deck, i) })
			}
		})
		arrow("›", "Next", 1)
	}), w/2-(dotsW+2*24+12)/2, y)
}

// prompt is the global prompt at the foot (prompt/GlobalPrompt.tsx): its
// words for the agent in front, and the keys a terminal wants under a thumb.
func (s *Store) prompt(c *ui.Context, k Ink, a *FleetAgent, w, h float64) {
	pw := min(promptW, w-32)
	draft := s.draftOf(a.ID)
	At(ui.Row(c).Size(float32(pw), 48).Padding(0, 6, 0, 8).Gap(8).AlignItems(ui.Center).Radius(24).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 28, 0, k.Shadow).Children(func() {
		// Who the words go to.
		ui.Row(c).Height(28).Padding(0, 6, 0, 2).Gap(7).AlignItems(ui.Center).Radius(999).Background(k.Paper2).Children(func() {
			ui.Box(c).Size(24, 24).Radius(12).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Padding(1.2).Children(func() {
				Avatar(c, FaceOf(a.ID, a.Harness, InkStatus(a.Phase), a.Orch, "mini"), 21.6)
			})
			ui.Text(c, a.Name).Font(Serif).FontSize(13).FontWeight(900).TextColor(k.Ink).NoWrap()
			ui.Text(c, "×").Font(Mono).FontSize(14).TextColor(k.Muted).Key("prompt-off").Label("Stop prompting " + a.Name).OnClick(func() { s.openFull("") })
		})
		// model · effort: the one tune button, aimed at this agent (card_tune.go).
		s.cardTune(c, k, a.ID, float32(w), float32(h))
		in := ui.TextInputBase(c.Key("prompt-"+a.ID), draft).Placeholder("Reply to " + a.Name + "…").Font(Mono).FontSize(13).
			TextColor(k.Ink).PlaceholderColor(k.Muted).CaretColor(k.Ink).Grow(1).Shrink(1).MinWidth(60).Label("Prompt " + a.Name)
		if in.Submitted() {
			s.sendReply(a.ID)
		}
		tray := func(icon, label string, ring bool, do func()) {
			bg, fg := k.Paper2, k.Ink
			if ring {
				bg, fg = k.Card, k.InkSoft
			}
			b := ui.Box(c).Size(26, 26).Radius(13).Background(bg).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				if icon == "Esc" {
					ui.Text(c, "Esc").Font(Mono).FontSize(11).FontWeight(600).TextColor(fg)
					return
				}
				Glyph(c, icon, fg, 13)
			}).Key("tray-" + label).Label(label)
			if ring {
				b.InsetShadow(0, 0, 0, 1, k.Hair2)
			}
			if icon == "Esc" {
				b.Width(38.5)
			}
			if do != nil {
				b.OnClick(do)
			}
		}
		key := func(seq string) func() {
			return func() {
				s.noteInput(a.ID)
				s.typeKeys(a.ID, seq)
			}
		}
		tray("attach", "Attach files", true, nil)
		tray("speak", "Speak replies aloud", true, nil)
		ui.Box(c).Size(1, 18).Background(k.Hair2)
		tray("Esc", "Escape", false, key("\x1b"))
		tray("key-left", "Arrow left", false, key("\x1b[D"))
		tray("key-down", "Arrow down", false, key("\x1b[B"))
		tray("key-up", "Arrow up", false, key("\x1b[A"))
		tray("key-right", "Arrow right", false, key("\x1b[C"))
		tray("paste", "Paste from the clipboard", false, nil)
		ui.Box(c).Size(26, 26).Radius(13).Background(k.Ink).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			Glyph(c, "more-tools", k.Paper, 13)
		}).Key("tray-more").Label("More tools")
		ui.Box(c).Size(32, 24).Radius(6).Background(k.Card).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			Glyph(c, "mic", k.Ink, 13)
		}).Key("tray-mic").Label("Dictate")
		ui.Box(c).Size(32, 24).Radius(6).Background(k.Gold).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			Glyph(c, "send", k.Ink, 13)
		}).Key("prompt-send").Label("Send").OnClick(func() { s.sendReply(a.ID) })
	}), (w-pw)/2, h-48-promptFoot+0.5).Key("prompt")
}

// typeKeys sends keys to an agent's terminal, in order with what its view types.
func (s *Store) typeKeys(id, data string) {
	if s.src == nil {
		return
	}
	if s.keys == nil {
		s.keys = make(chan termKeys, 256)
		go runKeys(s.ctx, s.src, s.keys)
	}
	s.keys <- termKeys{id, data}
}

// noteInput is when this window last typed into an agent: a view opened soon after claims its size.
func (s *Store) noteInput(id string) {
	if s.lastInput == nil {
		s.lastInput = map[string]time.Time{}
	}
	s.lastInput[id] = time.Now()
}

// recordless is a plain shell's card: no command, so no transcript (TerminalOverlay.tsx).
func (s *Store) recordless(a *FleetAgent) bool {
	if s.Workspace == nil {
		return false
	}
	for _, n := range s.Workspace.Nodes {
		if n.ID == a.ID {
			return strings.TrimSpace(n.Command) == "" && n.Kind == "terminal"
		}
	}
	return false
}

// lookOf is the full view's look for a: the chosen one, chat at first; live for a shell.
func (s *Store) lookOf(a *FleetAgent) string {
	if s.recordless(a) {
		return LookLive
	}
	if s.look == "" {
		return LookChat
	}
	return s.look
}
