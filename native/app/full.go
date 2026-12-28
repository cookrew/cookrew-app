package app

import (
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// An agent in full (zoom/FullView, stage/StageView.tsx, stage/deck.css,
// zoom/full-views.css): the deck's sheet with the agent's face, name and
// state, its tools, and its terminal; the deck's pager under it, a pip for
// each agent of the crew; the place it was opened from at the top; and the
// prompt at the foot, its words for this agent.

// openFull shows agent id in full; "" leaves it for the place it was opened from
// (full_back.go), or for the crew when the trail knows nothing of it. An artifact's card beside
// the conversation stays; one standing over it gives way, or the agent asked for would not show.
func (s *Store) openFull(id string) {
	if id == "" {
		s.leaveFull()
		return
	}
	if s.itemAlone() {
		s.closeItem()
	}
	if s.full == id {
		return
	}
	s.openedFull(id)
	s.shutFull() // the terminal and the transcript: the full view being left
	s.full, s.card = id, ""
	s.stop, s.focus = StopAgents, id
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
func (s *Store) termOf(a *FleetAgent, k Ink) *liveTerm { return s.termOfSkin(a, k, s.Skin) }

// termOfSkin is termOf with a palette of its own (the setup screen's, m17SetupScreen).
func (s *Store) termOfSkin(a *FleetAgent, k Ink, skin string) *liveTerm {
	if s.term != nil && s.term.id == a.ID && s.term.skin == skin {
		return s.term
	}
	if s.term != nil {
		s.term.Close()
	}
	if s.keys == nil {
		s.keys = make(chan termKeys, 256)
		go runKeys(s.ctx, s.src, s.keys)
	}
	last := s.lastInputFor(a.ID)
	if s.recordless(a) {
		last = time.Now() // a shell is opened to be used: it takes this view's size, not the last one's
	}
	s.term = openTerm(s.ctx, s.src, a.ID, k, skin, last, s.keys, func() { s.update(func() {}) })
	id := a.ID
	s.term.wantKeys, s.shellFresh = s.shellFresh == id, ""
	s.term.shell, s.term.said = s.recordless(a), func(words string) { s.p2NoteClip(id, words) }
	s.term.failed = func(err error) { s.update(func() { s.couldNotAttach(err) }) }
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
	g := fullGeoFor(w)
	foot := g.foot
	if s.fullCol {
		g = deskFullGeo // the Active column is a desk's, however narrow
		foot = fullColFoot
	}
	if s.shellAlone() {
		foot = fullColFoot // no box under it, in the whole stage either
	}
	if g.phone && s.shellTyping() {
		foot -= shellPagerH // no dots under it: the rows are worth more beside a keyboard
	}
	foot += s.pr.grow // the box's words run to lines: the sheet ends over them
	s.deep.phone = g.phone
	sw, sh := w-2*g.inset, h-g.inset-foot

	// The card in front moves with the deck's offset; its neighbours come in beside it (p1_deck_preview.go).
	s.p1DeckCards(c, k, crew, w, h, sw, sh, func() {
		if sub := s.frontSub(crew); sub != nil {
			// A subagent in front: its own sheet, read-only (stage/SubagentSheet.tsx).
			s.subagentSheet(c, k, a, *sub, sw, sh)
		} else {
			s.agentSheet(c, k, a, status, sw, sh)
		}
	})
	s.fullWhere(c, k, crew, w, h, g.inset+sh)
}

// agentCard is the agent's kind of card (card_window.go): its face, its name and state and the
// toolbar on the window's head; its transcript or its own terminal as the body.
type agentCard struct {
	cardBase
	a      *FleetAgent
	status string
}

// agentSheet is the agent's own sheet, the window both kinds of card stand on.
func (s *Store) agentSheet(c *ui.Context, k Ink, a *FleetAgent, status string, sw, sh float64) {
	g := s.geo()
	if k.sorbet != nil && g.phone {
		g.face, g.faceX, g.faceY, g.whoX, g.whoY, g.title = 36, 9, 7, 52, 6, 16
	}
	s.cardSheet(c, k, agentCard{cardBase{s, c, k}, a, status}, g, g.inset, g.inset, sw, sh)
}

func (ac agentCard) window(sw, sh float64, g fullGeo) cardWindow {
	s, c, k, a := ac.s, ac.c, ac.k, ac.a
	f := func(v float64) float32 { return float32(v) }
	// On narrow desk sheets the activity word needs the space below the tools; a phone's
	// head keeps it under the name, cut at the tools (full-views.css @media 700 · .zv-fv-who small).
	// The flat look's narrow head has its own line for the state, beside the model's (head): put
	// below the tools as well, the word lay over the model's.
	activityBelowTools := k.sorbet == nil && !g.phone && sw < fullHeadNarrowW && len(s.monsOf(a.ID)) > 0
	return cardWindow{
		key: "full-sheet", g: g, headBand: 65,
		head: func(look fullCardLook) { ac.head(look, sw, g, activityBelowTools) },
		body: func(look fullCardLook, top float64) { ac.body(look, sw, sh, g, top) },
		over: func(fullCardLook) { s.monitorsPanel(c, k, a, f(sw), activityBelowTools) },
	}
}

// head is the agent's head: face, name and state, the tools, and the ×.
func (ac agentCard) head(look fullCardLook, sw float64, g fullGeo, activityBelowTools bool) {
	s, c, k, a, status := ac.s, ac.c, ac.k, ac.a, ac.status
	f := func(v float64) float32 { return float32(v) }
	head, faceFont, titleInk := k, look.faceFont, look.titleInk
	// Under the head, the grip a drag pages the deck by (use-deck-swipe.ts · MOUSE_FROM .zv-fv-head).
	s.p1DeckGrip(c, a.ID, f(sw), g.rule)
	// Keyed as it is made: its drop state is read before the children are (prompt_give.go).
	face := At(g.faceBox(c, k, "full-face-"+a.ID).Children(func() {
		s.agentFace(c, k, a.ID, a.Harness, status, a.Orch, g.face, weightFor(g.face))
	}), float64(g.faceX), float64(g.faceY))
	if s.agentTakesDrops(face, a.ID, a.Name) {
		face.Border(2, k.Gold)
	}
	s.agentHold(face, a.ID, a.Name)
	toolsX := s.fullTools(c, head, a, sw)
	whoW := g.headWhoWidth(f(sw), toolsX)
	// A desk's head with its toolbar: the name has the room up to it, as an artifact's has
	// (card_window.go), and on a narrow card the row to itself, its state under it.
	narrow := s.fullKeysShown() && sw < fullHeadNarrowW
	if s.fullKeysShown() {
		whoW = cardWhoWidth(g, float64(toolsX))
	}
	// Its field or refusal over the head's foot and the body under it.
	who := ui.Column(c).Gap(g.whoGap)
	if g.phone {
		who.Width(whoW).Clip()
	}
	if s.nameOpen(a.ID, nameAtFull) {
		who.ZIndex(5)
	}
	At(who.Children(func() {
		// The head's name renames in place (NameHost · menu: ⋯ → Rename lands here too).
		name := func(w float32) {
			s.nameHostWith(c, head, nameAtFull, a.ID, a.Name, nameLook{faceFont, g.title, 600, titleInk, whoW}, nil, func(shown string) ui.Element {
				size := g.title
				if k.sorbet != nil {
					size = sizeToFit(c, shown, sorbetHeavy, g.title, headNameLeast, 600, w-1-float32(len([]rune(shown)))*g.title/100)
				}
				t := ui.Text(c, shown).Font(faceFont).FontSize(size).FontWeight(600).LetterSpacing(g.title / 100).LineHeight(1.15).TextColor(titleInk).SingleLine()
				if size < g.title && wordsWidth(c, shown, sorbetHeavy, size, 600) > w {
					t.Tooltip(shown) // cut all the same: the pointer reads it
				}
				if k.sorbet != nil {
					return t.Font(sorbetHeavy).MaxWidth(w)
				}
				return t.Width(w)
			})
		}
		if k.sorbet != nil {
			// The state word is as wide as what it says ("MONITORING · 1"); beside a name it leaves
			// no room for, it stands on the line under, as on a narrow card.
			word, _ := s.shownWord(a.ID, status, agentWord(*a, status))
			stateW := wordsWidth(c, Caps(word), k.Face, g.state, 700) + 9
			if narrow && wordsWidth(c, a.Name, sorbetHeavy, g.title, 600)+4 <= whoW-stateW {
				narrow = false // a short name has room for the state beside it: the model's line has its own
			}
			if g.phone && !s.recordless(a) && wordsWidth(c, a.Name, sorbetHeavy, headNameLeast, 600) > whoW-stateW {
				narrow = true
			}
			ui.Row(c).AlignItems(ui.Center).Gap(7).Children(func() {
				if narrow {
					name(whoW)
					return
				}
				name(max(1, whoW-stateW))
				if !activityBelowTools && !s.recordless(a) {
					s.stateWordSized(c, head, a, status, g.state)
				}
			})
			if s.recordless(a) {
				ui.Box(c).MaxWidth(whoW).Children(func() { s.stateWordSized(c, head, a, status, g.state) }) // its folder, on the line an agent's model has
			}
			if !s.recordless(a) { // a shell runs no model
				room := whoW - 14 // its ▾
				if narrow && !activityBelowTools {
					room -= stateW + 6
				}
				tune := func() ui.Element {
					meta := s.agentMeta(k, a.ID, a.Harness)
					return s.agentTuneLineAs(c, k, a.ID, meta, metaThatFits(c, k, meta, room), s.openPrompt)
				}
				if narrow {
					ui.Row(c).AlignSelf(ui.Start).MaxWidth(whoW).AlignItems(ui.Center).Gap(6).Children(func() {
						if !activityBelowTools {
							// The state keeps its width; the model's line takes what the row has left.
							ui.Box(c).Shrink(0).MaxWidth(whoW).Children(func() { s.stateWordSized(c, head, a, status, g.state) })
						}
						tune()
					})
				} else {
					tune().AlignSelf(ui.Start)
				}
			}
			return
		}
		name(whoW)
		if g.phone {
			if !activityBelowTools {
				s.stateWordSized(c, head, a, status, g.state)
			}
			return
		}
		// The state word and the harness · model · effort line share a row: the head holds
		// two lines, and only the line's own words take a press (the rest of the band drags the deck).
		ui.Row(c).AlignSelf(ui.Start).MaxWidth(whoW).AlignItems(ui.Center).Gap(8).Children(func() {
			if !activityBelowTools {
				s.stateWordSized(c, head, a, status, g.state)
			}
			if !s.recordless(a) {
				s.agentTuneLine(c, k, a.ID, s.agentTuneWords(a.ID, a.Harness), s.openPrompt)
			}
		})
	}), float64(g.whoX), float64(g.whoY))
	if activityBelowTools {
		At(ui.Column(c).Width(f(sw-88)).Clip().Children(func() {
			s.stateWord(c, head, a, status)
		}), 73, 49)
	}
	if !s.fullKeysShown() {
		s.fullDelKey(c, head, a, sw, g, look.bodyRadius) // a desk's head has its toolbar (fullTools · head_bar.go)
	}
}

// body is the agent's body: the transcript (chat, log) or the agent's own terminal (live).
func (ac agentCard) body(cardLook fullCardLook, sw, sh float64, g fullGeo, top float64) {
	s, c, k, a := ac.s, ac.c, ac.k, ac.a
	f := func(v float64) float32 { return float32(v) }
	skin := s.pageSkin()
	_, _, _, glassMark := glassOf(k)
	gl, poi, bodyRadius := glassMark != nil, cardLook.poi, cardLook.bodyRadius
	look := s.lookOf(a)
	// The body takes the sheet's width: the agent's artifacts stand in the Shelf, its own
	// first after the pinned (owner 12-15), and open as artifact cards beside it (owner 12-25).
	bw, bh := f(sw-14), f(sh)-g.rule-1-g.bodyFoot
	// A served session's line over the body (p2_served.go): the body starts under it.
	bodyY := top
	if sv := s.p2ServedOf(a.ID); sv != nil {
		At(s.p2ServedLine(c, k, sv, bw), 7, bodyY)
		bodyY += p2ServedH
		bh -= p2ServedH
	}
	// Files dragged over the body show the drop hint over all of it, and a drop attaches them
	// (p2_drop_hint.go). dropHeld stands in for a drag held over it (the Tester only drops).
	body := ui.Box(c).Size(bw, bh).Radius(k.R(bodyRadius)).Clip()
	served := s.p2ServedOf(a.ID) != nil
	over := body.FileDragOver() || s.deep.dropHeld
	if files := body.DroppedFiles(); files != nil && !served {
		s.fullDropped(a.ID, files)
	}
	At(body.Children(func() {
		// Last over the body, whichever look returns first; held in place while it is away.
		defer func() {
			if over {
				s.p2DropHint(c, k, bw, bh, served)
			} else {
				steadyGap(c)
			}
		}()
		// Why it cannot start, over whichever look (p2_failure.go); held in place while it is away.
		defer func() {
			if f := s.p2FailureOf(a); f != nil {
				s.p2FailureCard(c, k, a, f, bw)
			} else {
				steadyGap(c)
			}
		}()
		if !s.p6Local(a.ID) {
			if s.term != nil {
				s.term.Close()
				s.term = nil
			}
			p6StageWait(c, k, p6NotHere, bw, bh)
			return
		}
		if look != LookLive {
			if s.term != nil {
				s.term.Close()
				s.term = nil
			}
			s.chatBody(c, k, a, bw, bh)
			return
		}
		t := s.termOf(a, k)
		if t.Err != nil {
			ui.Text(c, "The terminal cannot start here: "+t.Err.Error()).Font(Mono).FontSize(12).TextColor(k.Muted).Wrap().Padding(16)
			return
		}
		// The pane holds the terminal: .popout-terminal's card round the grid and the theme's ground
		// under the cells, painted by the box under the (transparent) terminal (p2_term_ground.go).
		// On glass the pane paints no ground: the terminal's words sit on the sheet's glass.
		pane := ui.Box(c).Size(bw, bh).Clip()
		around := k.Card
		if poi {
			around = TermTheme(skin, k.Dark).Background
			pane = pane.Background(around)
		}
		if g, ok := t.Scr.(p2Grounded); ok && !gl {
			pane.Draw(func(p *ui.Painter, r ui.Rect) { g.Ground(p, r, around) })
		}
		pane.Children(func() {
			view := t.Scr.View(c.Key("term-"+a.ID), a.Name+"'s terminal")
			if s.shellAlone() && t.takesKeys(s.fullMax) || t.wantKeys {
				t.wantKeys = false
				view.Focus() // opened to be typed in
				c.Invalidate()
			}
			t.hasKeys = view.Focused()
		})
		if s.recordless(a) && t.shellEnded(a.Phase) {
			At(s.shellEndedLine(c, k, a, bw), 0, 0) // over the ended pane's empty screen, where its prompt was
		} else {
			steadyGap(c)
		}
	}), 7, bodyY)
	// The paste key's note, in the live look (p2_clip_note.go): over the body's top, which stays as it
	// is. It used to push the body down for its 1.6 s: the pane took another size and back, and the
	// terminal, built anew under it, lost the keyboard and what was selected.
	if note := s.p2ClipOf(a.ID); note != "" && look == LookLive {
		At(s.p2ClipLine(c, k, note, bw).Radius(k.R(12)), 7, bodyY)
	} else {
		steadyGap(c)
	}
}

// p2Grounded is a screen that draws its grid's ground itself (the desktop's, p2_term_ground.go): the
// body paints it under the terminal. The browser's cell grid paints its own.
type p2Grounded interface {
	Ground(p *ui.Painter, r ui.Rect, around ui.Color)
}

// fullDelKey is the head's × that retires the agent (a phone's head, and the renderer's).
//
// It is drawn 22 round at the head's top right. What takes its press reaches into the head
// round it (hit_slop.go): under a finger to the sheet's top and right, half the gap to the key
// on its left, and down the head, which holds nothing else there.
func (s *Store) fullDelKey(c *ui.Context, k Ink, a *FleetAgent, sw float64, g fullGeo, bodyRadius float32) {
	sl := evenSlop(1, 1)
	if fingerFirst(c) {
		sl = slop{top: 6, right: 6, bottom: 16, left: 3}
	}
	del := ui.Box(c.Key("full-del")).Size(22+sl.left+sl.right, 22+sl.top+sl.bottom).Padding(sl.top, sl.right, sl.bottom, sl.left).Label("Remove " + a.Name).Children(func() {
		ui.Box(c).Size(22, 22).Radius(k.R(min(11, bodyRadius))).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(14).TextColor(k.Muted)
		})
	})
	At(tapButtonIn(del, k.Ink, k.R(min(11, bodyRadius)), sl, false, func() { s.closing, s.closeErr = a.ID, "" }), sw-float64(g.delRight)-float64(sl.left), float64(g.delY)-float64(sl.top))
}

// fullWhere is the place it was opened from, the pager, and the prompt; sheetFoot
// is the sheet's foot in the stage.
func (s *Store) fullWhere(c *ui.Context, k Ink, crew []FleetAgent, w, h, sheetFoot float64) {
	a, _ := s.fullAgent()

	// Where it was opened from, at the top (zoom.css · .zv-controls at the full stop). At a
	// phone's width the header's round ‹ is the way back (p6PhoneFullRoute); the pill would
	// cover the head's CHAT toggle (Test Line, 0.7.16), so it is not drawn.
	// With the merged dock the head's keys carry the way back (full_active.go).
	if w <= p6NarrowW || dockMergedOn {
		steadyGap(c)
	} else {
		s.fullWherePill(c, k, w)
	}

	// The pager: a pip for each agent, the one in front a pill. On a phone the box's tray stands
	// where the dots would (owner 12-17 L260: the dots showed through Esc and the arrows); a phone
	// pages with its thumb, so they stand down while the tray is up.
	if w <= p6NarrowW && (s.pr.trayUp || s.shellTyping()) {
		steadyGap(c)
	} else {
		s.fullPager(c, k, crew, w, sheetFoot+6)
	}

	// The prompt: in the Active column it is the dock's, at the stage's foot (full_active.go).
	if s.fullCol || s.shellAlone() {
		return
	}
	s.prompt(c, k, a, w, h)
}

// fullWherePill is the round ‹ and "agents", centred at the stage's top.
func (s *Store) fullWherePill(c *ui.Context, k Ink, w float64) {
	backWord := s.fullBackWord()
	At(ui.Row(c).Height(36).Padding(4, 14, 4, 4).Gap(8).AlignItems(ui.Center).Radius(k.R(999)).Background(k.Card).Opacity(0.9).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.shadow(k.ShadowSm)).Children(func() {
		tapFeel(ui.Box(c).Size(28, 28).Radius(k.R(14)).Background(k.Paper).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "‹").Font(k.face()).FontSize(20).FontWeight(600).TextColor(k.Ink).LineHeight(1)
		}).Key("full-back").Label("Back to "+backWord).OnClick(func() { s.openFull("") }), k.Ink, k.R(14))
		ui.Text(c, backWord).Font(k.face()).FontSize(12).Italic().TextColor(k.InkSoft)
	}), w/2-52.4, 10).Key("full-where")
}

// fullTools is the head's tools: the look and the room's share. The makers (a
// note, a browser, a secret, the remote desktop) live in the Shelf's button
// group now (chat_shelf_tools.go · owner 12-15).
// It returns where the row starts in the sheet.
func (s *Store) fullTools(c *ui.Context, k Ink, a *FleetAgent, sw float64) float32 {
	room := s.p7CardRoom(a.ID, a.Name)
	var share func()
	var roomWidth float32
	if room != nil {
		if room.Room.Role == "owner" && s.p4ShareToWindow() {
			share = s.p4ReportShare
		}
		roomWidth = p7CardRoomToolsWidth(c, room.Room, share != nil)
	}
	g := s.geo()
	if s.fullKeysShown() {
		// A desk's head: one toolbar at the right (head_bar.go), the room's chips left of it.
		x := s.fullHeadBar(c, k, a, sw, g)
		if room != nil {
			x -= barGap + float64(roomWidth)
			At(ui.Row(c).Height(g.toolH).AlignItems(ui.Center).Children(func() { p7CardRoomTools(c, k, room.Room, share) }), x, float64(g.toolY))
		}
		return float32(x)
	}
	x := float32(sw) - 233 - roomWidth
	if g.toolsRight > 0 {
		x = float32(sw) - g.toolsRight - s.headToolsWidth(a, g, roomWidth)
	}
	At(ui.Row(c).Height(g.toolH).Gap(6).AlignItems(ui.Center).Children(func() {
		if room != nil {
			p7CardRoomTools(c, k, room.Room, share)
		}
		// The look's toggle (transcript-look.ts); a plain shell keeps no record, and has none.
		if !s.recordless(a) {
			look := s.lookOf(a)
			// header.css · .cr-look-toggle.cr-look-corner: inked in log, the seal's ring in live.
			bg, fg, ring := k.Card, k.Ink, k.Hair2
			switch look {
			case LookLog:
				bg, fg = k.Ink, k.Card
			case LookLive:
				fg, ring = k.Seal, k.Seal
			}
			toggle := ui.Box(c).Size(48, g.toolH).Radius(k.R(6)).Background(bg).InsetShadow(0, 0, 0, 1, ring).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				lookText(c, g, lookLabel[look]).TextColor(fg)
			}).Key("full-look").Label("Showing " + look + " — switch to " + nextLook(look))
			tapButton(toggle, fg, k.R(6), false, func() { s.look = nextLook(look) })
		}
	}), float64(x), float64(g.toolY))
	return x
}

// fullPager is the deck's pager (deck.css · .cr-deck-pager).
func (s *Store) fullPager(c *ui.Context, k Ink, crew []FleetAgent, w, y float64) {
	deck := s.deckOf(crew)
	at := s.deckAt(deck)
	reduced, now := c.Preferences().ReduceMotion, s.p6FaceNow()
	// DeckPager's arrows step the deck as a released drag does, and stop at its
	// ends (disabled at .35) rather than wrap.
	arrow := func(glyph, label string, d int) {
		off := at+d < 0 || at+d > len(deck)-1
		deckArrow(c, k, "pager-"+label, glyph, label, off, func() { s.p1DeckStep(d) }) // the card's arrows (full_card.go)
	}
	// DeckPager: a window of the crew's dots (7 on a phone, 11 else), the two at a cut
	// edge shrunk; a phone pages with its thumb, so its arrows and count go (deck.css @media 700).
	phone := s.deep.phone
	groups, current := pagerGroups(deck, at)
	win := pagerWindow(len(groups), current, map[bool]int{true: 7, false: 11}[phone])
	dotsW := 8.0
	for _, gr := range groups[win.from:win.to] {
		dotsW += 20
		if gr.owner == at {
			dotsW += 10
		}
		if pagerEdge(gr.index, win, len(groups)) == 0 {
			dotsW += 12 * float64(len(gr.subs))
		}
	}
	rowW := dotsW
	if !phone {
		rowW += 2*24 + 12
	}
	count := !phone && len(groups) > win.to-win.from
	At(ui.Row(c).Height(30).Gap(6).AlignItems(ui.Center).Children(func() {
		if !phone {
			arrow("‹", "Previous", -1)
		}
		ui.Row(c).Height(24).Padding(0, 4).Radius(k.R(13)).Background(k.Ink.Alpha(0.1)).AlignItems(ui.Center).Children(func() {
			for _, gr := range groups[win.from:win.to] {
				edge := pagerEdge(gr.index, win, len(groups))
				box := ui.Row(c).AlignItems(ui.Center)
				switch edge {
				case 1:
					box.TransformOrigin(0.5, 0.5).Scale(0.72, 0.72).Opacity(0.7)
				case 2:
					box.TransformOrigin(0.5, 0.5).Scale(0.45, 0.45).Opacity(0.45)
				}
				box.Children(func() {
					s.pagerPip(c, k, crew, deck, gr.owner, at, reduced, now)
					if edge == 0 {
						for _, i := range gr.subs {
							s.subBead(c, k, deck, i, i == at)
						}
					}
				})
			}
		})
		if !phone {
			arrow("›", "Next", 1)
		}
		if count {
			ui.Text(c, itoa(current+1)+"/"+itoa(len(groups))).Font(Mono).FontSize(10).LineHeight(1).LetterSpacing(0.6).TextColor(k.Muted).MinWidth(34)
		}
	}), w/2-rowW/2, y)
}

// pagerGroup is an agent's place in the deck and its subagents' after it.
type pagerGroup struct {
	index, owner int
	subs         []int
}

// pagerGroups is DeckPager's groups, and the one holding the card at.
func pagerGroups(deck []deckCard, at int) ([]pagerGroup, int) {
	var groups []pagerGroup
	current := 0
	for i, card := range deck {
		if card.kind == "sub" {
			if n := len(groups); n > 0 {
				groups[n-1].subs = append(groups[n-1].subs, i)
				if i == at {
					current = n - 1
				}
			}
			continue
		}
		if i == at {
			current = len(groups)
		}
		groups = append(groups, pagerGroup{index: len(groups), owner: i})
	}
	return groups, current
}

// pagerSpan is the window of groups shown, [from, to).
type pagerSpan struct{ from, to int }

// pagerWindow is deck.ts · pagerWindow: max groups round the current one.
func pagerWindow(count, current, most int) pagerSpan {
	if count <= most {
		return pagerSpan{0, count}
	}
	from := max(0, min(count-most, current-most/2))
	return pagerSpan{from, from + most}
}

// pagerEdge is deck.ts · pagerEdge: 2 at a cut edge of the window, 1 next to it, 0 elsewhere.
func pagerEdge(i int, win pagerSpan, count int) int {
	d := 1 << 30
	if win.from > 0 {
		d = i - win.from
	}
	if win.to < count {
		d = min(d, win.to-1-i)
	}
	switch d {
	case 0:
		return 2
	case 1:
		return 1
	}
	return 0
}

// pagerPip is one agent's pip: its state, or the ink pill when it is in front.
func (s *Store) pagerPip(c *ui.Context, k Ink, crew []FleetAgent, deck []deckCard, i, at int, reduced bool, now float64) {
	a := s.crewAgent(crew, deck[i].id)
	on, st := i == at, s.pipTone(a.ID, InkStatus(a.Phase))
	pw := float32(20)
	if on {
		pw = 30
	}
	// deck.css · cr-deck-lap / cr-deck-blink: the working arc turns, the waiting dot blinks.
	// What moves is painted at the frame's own time and asks for the next paint itself
	// (m15_face_paint.go): the page is not built again for a pip.
	turn, op := pipMotion(st, on, reduced, now)
	moving := !on && !reduced && (st == "working" || st == "waiting")
	still := float32(1)
	if st == "offline" && !on {
		still = 0.4 // .cr-deck-pip.agent.offline::before
	}
	// The pip takes its press over and under the strip too (pipSlop); it is drawn in its slot as before.
	m := pipSlop(c)
	pipPress(slopBox(c.Key("pip-"+a.ID), pw, 24, m).Label(a.Name).OnClick(func() { s.goDeck(deck, i) }), k, m).Children(func() {
		slopFace(ui.Box(c).Size(pw, 24)).Children(func() {
			dx, dw := (pw-8)/2, float32(8)
			if on {
				dx, dw = 5, 20
			}
			// POI: the pip is the avatar's state light, a square in its colour (skin_poi.go · poiLight).
			poiLit := k.machineBar() && (st == "working" || st == "waiting" || st == "failed" || st == "done" || st == "monitoring")
			ui.Box(c).Absolute().Left(dx).Top(8).Size(dw, 8).Opacity(still).PassThrough().Draw(func(p *ui.Painter, d ui.Rect) {
				turn, op := turn, op
				if moving {
					turn, op = pipMotion(st, on, reduced, s.faceTime(p))
					p.After(m15FaceEvery)
				}
				lit := float32(op)
				dot := func() {
					switch {
					case on:
						p.Fill(d, k.Ink, k.RF(4)) // .cr-deck-pip.agent.on::before: a pill in ink, whatever its state
					case poiLit:
						p.Fill(d, k.ledColor(st).Alpha(lit), 0)
					case st == "waiting" || st == "failed":
						p.Fill(d, k.Wait.Alpha(lit), k.RF(4))
					case st == "done":
						p.Fill(d, k.Seal, k.RF(4))
					case st == "monitoring":
						p.Stroke(d, k.Watch, k.RF(4), 1.5) // .cr-deck-pip.agent.monitoring: the watch's teal ring
					case st == "working":
						p.FillConicGradient(d, ui.ConicGradient{Stops: []ui.GradientStop{{Color: k.Wait, At: 0}, {Color: k.Wait, At: 1.0 / 3}, {Color: ui.Transparent, At: 1.0 / 3}, {Color: ui.Transparent, At: 1}}}, 4)
						p.Stroke(d, k.Card, k.RF(4), 4) // inset 0 0 0 4px card (MyGo strokes inside the rect, as box-shadow inset does)
						p.Stroke(d, k.Muted, k.RF(4), 1.5)
					default:
						p.Stroke(d, k.Muted, k.RF(4), 1.5)
					}
				}
				if turn != 0 {
					p.Transform(ui.Rotation(float32(turn)), d.X+d.W/2, d.Y+d.H/2, dot)
					return
				}
				dot()
			})
		})
	})
}

// prompt is the global prompt at the foot (prompt/GlobalPrompt.tsx, prompt_box.go):
// an agent's full view holds it open.
func (s *Store) prompt(c *ui.Context, k Ink, a *FleetAgent, w, h float64) {
	s.pr.pinned = true
	shell := a != nil && s.deep.phone && s.recordless(a)
	if s.oneBarOn() {
		// The bar's icons open their lists here as on the chat page (dock_merged.go · dockPendingOver).
		s.p6.narrow = w <= p6NarrowW
		s.dockPendingOver(c, k, float32(h))
	} else {
		steadyGap(c)
		steadyGap(c)
	}
	if shell {
		s.shellFoot(c, k, a, w, h) // typed into, not sent to
		return
	}
	s.globalPrompt(c, k, w, h, h-48-promptFoot)
}

// typeKeys sends keys to an agent's terminal, in order with what its view types.
func (s *Store) typeKeys(id, data string) {
	s.typeKeysThen(id, data, nil)
}

// typeKeysThen is typeKeys whose done (when set) hears how the write went, off the UI thread.
func (s *Store) typeKeysThen(id, data string, done func(error)) {
	if s.src == nil {
		return
	}
	// A room member never types into a terminal (owner 2026-12-10): LIVE is read, not driven.
	if s.member != nil {
		if done != nil {
			go done(errMemberKeys)
		}
		return
	}
	if s.keys == nil {
		s.keys = make(chan termKeys, 256)
		go runKeys(s.ctx, s.src, s.keys)
	}
	if t := s.term; t != nil && t.id == id && s.recordless(&FleetAgent{ID: id}) {
		t.touch() // typed from the box: this view is the shell's, as a key in it says
	}
	s.keys <- termKeys{id, data, done}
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
	if i := s.nodeAt(a.ID); i >= 0 {
		n := &s.Workspace.Nodes[i]
		return strings.TrimSpace(n.Command) == "" && n.Kind == "terminal"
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
