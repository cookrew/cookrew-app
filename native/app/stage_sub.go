package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/egoist/mygo/ui"
)

// A subagent's card in the deck (stage/deck.ts, stage/SubagentSheet.tsx,
// stage/DeckParts.tsx · DeckPager, deck.css): every agent in the crew's
// order, each one's subagents this turn dealt right after it, paged
// sideways. A subagent's sheet is its parent's name over its own and its
// transcript, read-only; a workflow run's is its phases and its agents. The
// prompt below still talks to the parent.

type deckCard struct {
	kind    string // agent | sub
	key     string
	id      string // the agent's, or the subagent's parent
	agentID string
	nth, of int
	info    SubagentInfo
}

type subPick struct {
	parent, agentID string
	open            string // a workflow agent whose transcript is open
	chat            *subChat
}

// subChat is one subagent transcript: the stream's tail, the one exchange it is.
type subChat struct {
	stream string
	block  *TraceBlock
	read   bool
	cancel context.CancelFunc
	fold   *chatModel
}

func (s *Store) deckOf(crew []FleetAgent) []deckCard {
	var out []deckCard
	for _, a := range crew {
		out = append(out, deckCard{kind: "agent", key: a.ID, id: a.ID})
		subs := s.subsOf(a.ID)
		for i, info := range subs {
			out = append(out, deckCard{kind: "sub", key: a.ID + "/sub/" + info.ID, id: a.ID, agentID: info.ID, nth: i + 1, of: len(subs), info: info})
		}
	}
	return out
}

func (s *Store) crewAgent(crew []FleetAgent, id string) FleetAgent {
	for _, a := range crew {
		if a.ID == id {
			return a
		}
	}
	return FleetAgent{ID: id}
}

// deckAt is the card in front: the picked subagent when it is still dealt, else the agent.
func (s *Store) deckAt(deck []deckCard) int {
	if p := s.deep.subPick; p != nil && p.parent == s.full {
		for i, c := range deck {
			if c.kind == "sub" && c.id == p.parent && c.agentID == p.agentID {
				return i
			}
		}
	}
	for i, c := range deck {
		if c.kind == "agent" && c.id == s.full {
			return i
		}
	}
	return 0
}

// goDeck brings card i to the front.
func (s *Store) goDeck(deck []deckCard, i int) {
	if i < 0 || i >= len(deck) {
		return
	}
	card := deck[i]
	s.pickSub(nil)
	if card.kind == "sub" {
		s.pickSub(&subPick{parent: card.id, agentID: card.agentID})
	}
	if s.full != card.id {
		p := s.deep.subPick
		s.openFull(card.id)
		s.deep.subPick = p
	}
}

func (s *Store) pickSub(p *subPick) {
	if old := s.deep.subPick; old != nil && old.chat != nil {
		old.chat.cancel()
	}
	s.deep.subPick = p
}

// frontSub is the subagent card in front, if one is.
func (s *Store) frontSub(crew []FleetAgent) *deckCard {
	deck := s.deckOf(crew)
	if len(deck) == 0 {
		return nil
	}
	at := s.deckAt(deck)
	if deck[at].kind == "sub" {
		return &deck[at]
	}
	if s.deep.subPick != nil {
		// Its turn is over and it left the deck: the front is its agent's again.
		s.pickSub(nil)
	}
	return nil
}

// subChatOf opens a subagent's (or a workflow agent's) transcript: its stream's tail.
func (s *Store) subChatOf(p *subPick, stream string) *subChat {
	if p.chat != nil && p.chat.stream == stream {
		return p.chat
	}
	if p.chat != nil {
		p.chat.cancel()
	}
	ctx, cancel := context.WithCancel(s.ctx)
	sc := &subChat{stream: stream, cancel: cancel, fold: &chatModel{open: map[string]bool{}}}
	p.chat = sc
	src := s.src
	go func() {
		raw, err := src.StreamOpen(ctx, stream)
		var open streamOpen
		if err == nil {
			json.Unmarshal(raw, &open)
		}
		s.update(func() {
			sc.read = true
			if open.Tail != nil && open.Tail.Block != nil {
				sc.block = open.Tail.Block
			}
		})
		src.FollowTail(ctx, stream, false, func(raw json.RawMessage) {
			var t streamTail
			if json.Unmarshal(raw, &t) == nil && t.Block != nil {
				s.update(func() { sc.block = t.Block })
			}
		})
	}()
	return sc
}

var subFace = map[string]string{"running": "working", "done": "done", "failed": "failed"}
var subWord = map[string]string{"running": "running", "done": "returned", "failed": "failed"}

// subagentSheet draws a subagent's card at the sheet's place, sw×sh.
func (s *Store) subagentSheet(c *ui.Context, k Ink, parent *FleetAgent, card deckCard, sw, sh float64) {
	f := func(v float64) float32 { return float32(v) }
	info := card.info
	p := s.deep.subPick
	now := float64(time.Now().UnixMilli())
	if c.Shortcut(0, ui.KeyEscape) {
		s.pickSub(nil)
		return
	}
	At(ui.Box(c).Size(f(sw), f(sh)).Background(k.Card).Radius(k.R(16)).Border(1, k.Hair2).Shadow(0, 14, 40, 0, k.shadow(k.Shadow)).Clip().Children(func() {
		s.p1DeckGrip(c, card.key, f(sw), 78) // the head is the grip (use-deck-swipe.ts · MOUSE_FROM)
		At(ui.Box(c).Size(46, 46).Children(func() {
			s.inkFace(c, FaceOf("sub:"+info.ID, parent.Harness, subFace[info.State], false, weightFor(46)), 46, subFace[info.State])
		}), 15, 11)
		At(ui.Column(c).Gap(3).AlignItems(ui.Start).Children(func() {
			what := "subagent"
			if info.Workflow != nil {
				what = "workflow"
			}
			tapFeel(ui.Text(c, parent.Name+" › "+what+" "+itoa(card.nth)+"/"+itoa(card.of)).Font(Mono).FontSize(10).LetterSpacing(0.4).LineHeight(1.3).
				TextColor(k.Seal).Padding(2, 8).Radius(k.R(9)).Background(k.Wash).NoWrap().
				Key("sub-crumb").Label("Back to "+parent.Name).OnClick(func() { s.pickSub(nil) }), k.Ink, k.R(9))
			ui.Text(c, info.Type).Font(k.face()).FontSize(21).FontWeight(600).LineHeight(1.15).TextColor(k.Ink).SingleLine().Width(f(sw - 120))
			ui.Row(c).Gap(10).Children(func() {
				word := subWord[info.State]
				if info.Workflow != nil && info.State == "done" {
					word = "finished"
				}
				col := k.Ink
				switch info.State {
				case "running":
					col = k.Wait
				case "failed":
					col = k.legible(ui.Hex("#b3392f"))
				}
				small := func(t string, col ui.Color) {
					ui.Text(c, Caps(t)).Font(Mono).FontSize(10.5).LetterSpacing(1.05).TextColor(col).NoWrap()
				}
				small(word, col)
				if info.Workflow != nil {
					small(itoa(len(info.Workflow.Agents))+" agents", k.InkSoft)
				}
				small(ageWords(now-info.StartedAt), k.InkSoft)
				if info.Tokens > 0 {
					small("↓"+tokenWords(info.Tokens), k.InkSoft)
				}
				small("read-only", k.InkSoft)
			})
		}), 73, 8)
		At(ui.Box(c).Size(f(sw-14), f(sh-82)).Radius(k.R(12)).Clip().Background(k.Card).Children(func() {
			if info.Workflow != nil {
				s.workflowRun(c, k, parent, card, f(sw-14), f(sh-82))
				return
			}
			s.subTranscript(c, k, parent, p, parent.ID+"/sub/"+info.ID, info.State == "running", f(sw-14), f(sh-82))
		}), 7, 78)
	}), s.geo().inset, s.geo().inset).Key("sub-sheet")
}

// subTranscript is its one exchange, drawn by the chat's own row; nothing to page.
func (s *Store) subTranscript(c *ui.Context, k Ink, parent *FleetAgent, p *subPick, stream string, running bool, w, h float32) {
	sc := s.subChatOf(p, stream)
	foot := "It handed its answer back to " + parent.Name + "."
	if running {
		foot = "Still working. Read-only: the box below talks to " + parent.Name + "."
	}
	ui.Scroll(c).Size(w, h).Key("sub-scroll-" + stream).Children(func() {
		ui.Column(c).Width(w).Padding(8, 18, 24, 18).Children(func() {
			if sc.block == nil {
				ui.Text(c, "Reading its transcript…").Font(Mono).FontSize(11).LetterSpacing(1.1).TextColor(k.Muted).Padding(24, 0)
			} else {
				b := *sc.block
				fin := !running
				b.Final = &fin
				s.chatTurn(c, k, parent, sc.fold, b, w-36, true)
			}
			ui.Text(c, foot).Font(k.face()).FontSize(12.5).LineHeight(1.5).TextColor(k.Muted).Width(w-36).Margin(14, 0, 0, 0).
				Padding(10, 0, 0, 0).BorderWidth(1, 0, 0, 0).BorderColor(k.Hair2)
		})
	})
}

// workflowRun is a workflow's card: its phases, the current one marked, then its agents by phase.
func (s *Store) workflowRun(c *ui.Context, k Ink, parent *FleetAgent, card deckCard, w, h float32) {
	p := s.deep.subPick
	run := card.info.Workflow
	running := card.info.State == "running"
	if p.open != "" {
		for _, ag := range run.Agents {
			if ag.ID != p.open {
				continue
			}
			ag := ag
			label := ag.Label
			if ag.Phase != "" {
				label = ag.Phase + " · " + label
			}
			ui.Column(c).Size(w, h).Children(func() {
				tapFeel(ui.Text(c, "‹ "+label).Font(Mono).FontSize(10.5).TextColor(k.Ink).Padding(3, 9).Margin(8, 14, 0, 14).Radius(k.R(9)).Background(k.Wash).
					Key("wf-back").Label("Back to the run").OnClick(func() { p.open = "" }), k.Ink, k.R(9))
				s.subTranscript(c, k, parent, p, parent.ID+"/sub/"+card.info.ID+"~"+ag.ID, ag.State == "running", w, h-34)
			})
			return
		}
		p.open = ""
	}
	phases := run.Phases
	if len(phases) == 0 {
		seen := map[string]bool{}
		for _, ag := range run.Agents {
			if ag.Phase != "" && !seen[ag.Phase] {
				seen[ag.Phase] = true
				phases = append(phases, ag.Phase)
			}
		}
	}
	nowAt := -1
	if run.Phase != nil {
		for i, ph := range phases {
			if ph == *run.Phase {
				nowAt = i
			}
		}
	}
	foot := "It handed its result back to " + parent.Name + "."
	if running {
		foot = "Still running. Read-only: the box below talks to " + parent.Name + "."
	}
	iw := w - 36
	ui.Scroll(c).Size(w, h).Key("wf-scroll").Children(func() {
		ui.Column(c).Width(w).Padding(8, 18, 24, 18).Gap(10).Children(func() {
			ui.Text(c, card.info.Description).Font(k.face()).FontSize(14).LineHeight(1.5).TextColor(k.InkSoft).Wrap().Width(iw)
			ui.Row(c).Width(iw).Wrap().Gap(4).Children(func() {
				for i, ph := range phases {
					t := ui.Text(c, itoa(i+1)+" "+ph).Font(Mono).FontSize(10.5).LetterSpacing(0.4).LineHeight(1.3).Padding(3, 9).Radius(k.R(10))
					switch {
					case i < nowAt || (!running && i <= nowAt):
						t.TextColor(k.Ink).InsetShadow(0, 0, 0, 1, k.Muted)
					case i == nowAt:
						t.TextColor(k.Card).Background(k.Ink)
					default:
						t.TextColor(k.Muted).InsetShadow(0, 0, 0, 1, k.Hair2)
					}
				}
			})
			for _, ph := range phases {
				var here []WorkflowAgentInfo
				done := 0
				for _, ag := range run.Agents {
					if ag.Phase == ph {
						here = append(here, ag)
						if ag.State == "done" {
							done++
						}
					}
				}
				if len(here) == 0 {
					continue
				}
				ui.Column(c).Width(iw).Gap(2).Children(func() {
					ui.Row(c).Gap(6).Children(func() {
						ui.Text(c, Caps(ph)).Font(Mono).FontSize(10).FontWeight(600).LetterSpacing(1.2).TextColor(k.Muted)
						ui.Text(c, itoa(done)+"/"+itoa(len(here))).Font(Mono).FontSize(10).TextColor(k.Muted)
					})
					for _, ag := range here {
						ag := ag
						tapFeel(ui.Row(c).Width(iw).Padding(6, 8).Gap(8).Radius(k.R(8)).AlignItems(ui.Center).Key("wf-"+ag.ID).Label("Open its transcript").
							OnClick(func() { p.open = ag.ID }), k.Ink, k.R(8)).Children(func() {
							ui.Box(c).Size(7, 7).Draw(func(pt *ui.Painter, r ui.Rect) {
								switch ag.State {
								case "done":
									pt.Fill(r, k.Ink.Alpha(0.35), 3.5)
								case "failed":
									pt.Stroke(ui.Rect{X: r.X + 0.7, Y: r.Y + 0.7, W: 5.6, H: 5.6}, k.Ink, 2.8, 1.4)
								default:
									pt.Fill(r, k.Wait, 3.5)
								}
							})
							ui.Text(c, ag.Label).Font(Mono).FontSize(11.5).FontWeight(600).TextColor(k.Ink).SingleLine().MaxWidth(iw * 0.45)
							ui.Text(c, ag.Latest).Font(Mono).FontSize(11.5).TextColor(k.InkSoft).SingleLine().Grow(1).Shrink(1).MinWidth(0)
							if ag.Tokens > 0 {
								ui.Text(c, "↓"+tokenWords(ag.Tokens)).Font(Mono).FontSize(11.5).TextColor(k.Muted).NoWrap()
							}
						})
					}
				})
			}
			ui.Text(c, foot).Font(k.face()).FontSize(12.5).LineHeight(1.5).TextColor(k.Muted).Width(iw).Margin(14, 0, 0, 0).
				Padding(10, 0, 0, 0).BorderWidth(1, 0, 0, 0).BorderColor(k.Hair2)
		})
	})
}

// subBead is a subagent's bead on the pager, after its agent's pip (deck.css · .cr-deck-pip.sub).
func (s *Store) subBead(c *ui.Context, k Ink, deck []deckCard, i int, on bool) {
	card := deck[i]
	tapFeel(ui.Box(c).Size(12, 24).Key("bead-"+card.key).Label(card.info.Type).OnClick(func() { s.goDeck(deck, i) }), k.Ink, 0).Draw(func(p *ui.Painter, r ui.Rect) {
		w := float32(5)
		if on {
			w = 12
		}
		d := ui.Rect{X: r.X + (r.W-w)/2, Y: r.Y + 9.5, W: w, H: 5}
		switch {
		case card.info.State == "failed":
			p.Stroke(ui.Rect{X: d.X + 0.6, Y: d.Y + 0.6, W: d.W - 1.2, H: 3.8}, k.Ink, k.RF(1.9), 1.2)
		case card.info.State == "done":
			a := float32(0.35)
			if on {
				a = 1
			}
			p.Fill(d, k.Ink.Alpha(a), k.RF(2.5))
		default:
			a := float32(0.7)
			if on {
				a = 1
			}
			p.Fill(d, k.Wait.Alpha(a), k.RF(2.5))
		}
	})
}
