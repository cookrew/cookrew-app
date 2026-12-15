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
// (full_back.go), or for the crew when the trail knows nothing of it.
func (s *Store) openFull(id string) {
	if s.full == id {
		return
	}
	if id == "" {
		s.leaveFull()
		return
	}
	s.openedFull(fullPlace{agent: id})
	s.shutFull() // the terminal, the transcript and the floats: the full view being left (arts_float.go)
	s.full, s.item, s.card = id, "", ""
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
	s.term = openTerm(s.ctx, s.src, a.ID, k, skin, s.lastInputFor(a.ID), s.keys, func() { s.update(func() {}) })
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
	s.deep.phone = g.phone
	sw, sh := w-2*g.inset, h-g.inset-foot

	// The card in front moves with the deck's offset; its neighbours come in beside it (p1_deck_preview.go).
	s.p1DeckCards(c, k, crew, w, h, sw, sh, func() {
		if sub := s.frontSub(crew); sub != nil {
			// A subagent in front: its own sheet, read-only (stage/SubagentSheet.tsx).
			s.subagentSheet(c, k.Slate(), a, *sub, sw, sh)
		} else {
			// Under Pixel Bloom the sheet is the slate card, read in its own ink (skin_bloom.go).
			s.agentSheet(c, k.Slate(), a, status, sw, sh)
		}
	})
	s.fullWhere(c, k, crew, w, h, g.inset+sh)
}

// agentSheet is the agent's own sheet: its head, its body and its artifacts.
func (s *Store) agentSheet(c *ui.Context, k Ink, a *FleetAgent, status string, sw, sh float64) {
	g := s.geo()
	f := func(v float64) float32 { return float32(v) }
	// The sheet: paper, glass, or the flat POI monitor frame.
	sheet := ui.Box(c).Size(f(sw), f(sh))
	skin := s.pageSkin()
	_, _, _, glassMark := glassOf(k)
	gl, poi := glassMark != nil, skin == "poi"
	head, faceFont, titleInk, bodyRadius := k, k.face(), k.Ink, float32(12)
	if poi {
		sheet = poiFrame(sheet, k)
		head, faceFont, titleInk, bodyRadius = k, k.Face, k.Ink, 0
	} else {
		if gl {
			sheet = glassSheet(sheet, k)
		} else {
			sheet = sheet.Background(k.Card).Radius(k.sheetRadius())
		}
		sheet = sheet.InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 14, 40, 0, k.shadow(k.Shadow))
	}
	At(sheet.Children(func() {
		if poi {
			poiHead(c, k, f(sw), 65)
		}
		// Under the head, the grip a drag pages the deck by (use-deck-swipe.ts · MOUSE_FROM .zv-fv-head).
		s.p1DeckGrip(c, a.ID, f(sw), g.rule)
		// Its head: face, name and state, the tools, and the ×.
		// Keyed as it is made: its drop state is read before the children are (prompt_give.go).
		face := At(g.faceBox(c, k, "full-face-"+a.ID).Children(func() {
			s.agentFace(c, k, a.ID, a.Harness, status, a.Orch, g.face, weightFor(g.face))
		}), float64(g.faceX), float64(g.faceY))
		if s.agentTakesDrops(face, a.ID, a.Name) {
			face.Border(2, k.Gold)
		}
		s.cardMenuPress(face, a.ID)
		// On narrow desk sheets the activity word needs the space below the tools; a phone's
		// head keeps it under the name, cut at the tools (full-views.css @media 700 · .zv-fv-who small).
		activityBelowTools := !g.phone && sw < 520 && len(s.monsOf(a.ID)) > 0
		toolsX := s.fullTools(c, head, a, sw)
		whoW := g.headWhoWidth(f(sw), toolsX)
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
			s.nameHostWith(c, head, nameAtFull, a.ID, a.Name, nameLook{faceFont, g.title, 600, titleInk, whoW}, nil, func(shown string) ui.Element {
				return ui.Text(c, shown).Font(faceFont).FontSize(g.title).FontWeight(600).LetterSpacing(g.title / 100).LineHeight(1.15).TextColor(titleInk).SingleLine().Width(whoW)
			})
			if !activityBelowTools {
				s.stateWordSized(c, head, a, status, g.state)
			}
		}), float64(g.whoX), float64(g.whoY))
		if activityBelowTools {
			At(ui.Column(c).Width(f(sw-88)).Clip().Children(func() {
				s.stateWord(c, head, a, status)
			}), 73, 49)
		}
		if s.fullKeysShown() {
			// Back, full screen and close in one pill; retiring the agent is the ⋯ menu's (⌘W).
			s.fullHeadKeys(c, head, a, sw, g)
		} else {
			s.fullDelKey(c, head, a, sw, g, bodyRadius)
		}

		// full-views.css · .zv-fv-head's border-bottom: a hairline at the head's foot (y 65 of the sheet, 50 on a phone).
		if !poi {
			At(ui.Box(c).Size(f(sw), 1).Background(k.Hair).PassThrough(), 0, float64(g.rule))
		}

		// Its body: the transcript (chat, log) or the agent's own terminal (live).
		look := s.lookOf(a)
		aw := s.artsWidth(a)
		// A phone keeps the transcript the sheet's width and the artifacts a row under it.
		phone := sw <= artsPhoneW
		rowH := 0.0
		if phone {
			aw, rowH = 0, float64(s.artsRowH(a))
		}
		bw, bh := f(sw-14)-aw, f(sh)-g.rule-1-g.bodyFoot-f(rowH)
		// A served session's line over the body (p2_served.go): the body starts under it.
		bodyY := float64(g.rule) + 1
		// The paste key's note, in the live look (p2_clip_note.go): over everything else in the body.
		if note := s.p2ClipOf(a.ID); note != "" && look == LookLive {
			At(s.p2ClipLine(c, k, note, bw).Radius(k.R(12)), 7, bodyY)
			bodyY += p2ClipH
			bh -= p2ClipH
		}
		if sv := s.p2ServedOf(a.ID); sv != nil {
			At(s.p2ServedLine(c, k, sv, bw), 7, bodyY)
			bodyY += p2ServedH
			bh -= p2ServedH
		}
		open := s.p2Attached(a)
		s.deep.arts.cut = 0
		if open != nil {
			s.deep.arts.cut = p2Cut(bh)
		}
		// Files dragged over the body show the drop hint over all of it, and a drop attaches them
		// (p2_drop_hint.go). dropHeld stands in for a drag held over it (the Tester only drops).
		body := ui.Box(c).Size(bw, bh).Radius(k.R(bodyRadius)).Clip()
		served := s.p2ServedOf(a.ID) != nil
		over := body.FileDragOver() || s.deep.dropHeld
		if files := body.DroppedFiles(); files != nil && !served {
			if paste := m17BuildAttachmentPaste(files); paste != "" {
				s.noteInput(a.ID)
				s.typeKeys(a.ID, paste)
			}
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
			defer s.p2AttachPanel(c, k, a, open, bw, bh)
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
				ui.Text(c, "The terminal cannot start here: "+t.Err.Error()).Font(k.mono()).FontSize(12).TextColor(k.Muted).Wrap().Padding(16)
				return
			}
			gh := bh
			if open != nil {
				gh = s.deep.arts.cut
			}
			// The pane holds the terminal: .popout-terminal's card round the grid and the theme's ground
			// under the cells, painted by the box under the (transparent) terminal (p2_term_ground.go).
			// On glass the pane paints no ground: the terminal's words sit on the sheet's glass.
			pane := ui.Box(c).Size(bw, gh).Clip()
			around := k.Card
			if poi {
				around = TermTheme(skin, k.Dark).Background
				pane = pane.Background(around)
			}
			if g, ok := t.Scr.(p2Grounded); ok && !gl {
				pane.Draw(func(p *ui.Painter, r ui.Rect) { g.Ground(p, r, around) })
			}
			pane.Children(func() { t.Scr.View(c.Key("term-"+a.ID), a.Name+"'s terminal") })
		}), 7, bodyY)
		// The column follows the transcript's 6 right margin, to the sheet's inner edge.
		s.deep.arts.fl.geo = artGeo{bx: 7, by: f(bodyY), bw: bw, bh: bh, colX: f(sw-1) - aw}
		if phone {
			s.agentArtifacts(c, k, a, 1, f(sh-1)-f(rowH), f(sw-2), f(rowH), true) // .zv-fv-arts inside the sheet's 1px edge
		} else {
			s.agentArtifacts(c, k, a, f(sw-1)-aw, 66, aw, f(sh-69))
		}
		// The cards pulled out of it, over the transcript (arts_float.go).
		s.artFloats(c, k, a)
		s.monitorsPanel(c, k, a, f(sw), activityBelowTools)
		s.secretMaker(c, k, a, g.secretRight, g.secretTop)
	}), g.inset, g.inset).Key("full-sheet")
}

// fullDelKey is the head's × that retires the agent (a phone's head, and the renderer's).
func (s *Store) fullDelKey(c *ui.Context, k Ink, a *FleetAgent, sw float64, g fullGeo, bodyRadius float32) {
	At(ui.Box(c).Size(22, 22).Radius(k.R(min(11, bodyRadius))).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, "×").Font(k.mono()).FontSize(14).TextColor(k.Muted)
	}), sw-float64(g.delRight), float64(g.delY)).Key("full-del").Label("Remove " + a.Name).OnClick(func() { s.closing, s.closeErr = a.ID, "" })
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

	// The pager: a pip for each agent, the one in front a pill.
	s.fullPager(c, k, crew, w, sheetFoot+6)

	// The prompt: in the Active column it is the dock's, at the stage's foot (full_active.go).
	if s.fullCol {
		return
	}
	s.prompt(c, k, a, w, h)
}

// fullWherePill is the round ‹ and "agents", centred at the stage's top.
func (s *Store) fullWherePill(c *ui.Context, k Ink, w float64) {
	backWord := s.fullBackWord()
	At(ui.Row(c).Height(36).Padding(4, 14, 4, 4).Gap(8).AlignItems(ui.Center).Radius(k.R(999)).Background(k.Card).Opacity(0.9).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.shadow(k.ShadowSm)).Children(func() {
		ui.Box(c).Size(28, 28).Radius(k.R(14)).Background(k.Paper).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "‹").Font(k.face()).FontSize(20).FontWeight(600).TextColor(k.Ink).LineHeight(1)
		}).Key("full-back").Label("Back to " + backWord).OnClick(func() { s.openFull("") })
		ui.Text(c, backWord).Font(k.face()).FontSize(12).Italic().TextColor(k.InkSoft)
	}), w/2-52.4, 10).Key("full-where")
}

// fullTools is the head's tools: the look, a new note, browser or secret of
// this agent's, and its remote desktop.
// It returns where the row starts in the sheet.
func (s *Store) fullTools(c *ui.Context, k Ink, a *FleetAgent, sw float64) float32 {
	room := s.p7CardRoom(a.ID, a.Name)
	var share func()
	var roomWidth float32
	if room != nil {
		if room.Room.Role == "owner" && s.p4ShareToWindow() {
			share = s.p4ReportShare
		}
		roomWidth = p7CardRoomToolsWidth(c, k, room.Room, share != nil)
	}
	g := s.geo()
	x := float32(sw) - 233 - roomWidth
	if s.fullKeysShown() {
		x -= fullKeysW + fullKeysIn - g.delRight // the keys' pill is wider than the × it replaces
	}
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
			ui.Box(c).Size(48, g.toolH).Radius(k.R(6)).Background(bg).InsetShadow(0, 0, 0, 1, ring).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				lookText(c, k, g, lookLabel[look]).TextColor(fg)
			}).Key("full-look").Label("Showing " + look + " — switch to " + nextLook(look)).OnClick(func() { s.look = nextLook(look) })
		}
		s.makeTool(c, k, a, "note", "fv-note")
		s.makeTool(c, k, a, "browser", "fv-browser")
		s.makeTool(c, k, a, "secret", "fv-secret")
		s.stageDeskTool(c, k)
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
		b := ui.Box(c).Size(24, 22).Radius(k.R(7)).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, glyph).Font(k.mono()).FontSize(13).TextColor(k.Ink)
		}).Key("pager-" + label).Label(label)
		if off {
			b.Opacity(.35)
		} else {
			b.OnClick(func() { s.p1DeckStep(d) })
		}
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
			ui.Text(c, itoa(current+1)+"/"+itoa(len(groups))).Font(k.mono()).FontSize(10).LineHeight(1).LetterSpacing(k.track(0.6)).TextColor(k.Muted).MinWidth(34)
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
	turn, op := pipMotion(st, on, reduced, now)
	if turn != 0 || op != 1 {
		s.m15.faceDrawn.Store(true) // the face clock draws the next frame (m15_face.go)
	}
	if st == "offline" && !on {
		op = 0.4 // .cr-deck-pip.agent.offline::before
	}
	ui.Box(c).Size(pw, 24).Key("pip-" + a.ID).Label(a.Name).OnClick(func() { s.goDeck(deck, i) }).Children(func() {
		dx, dw := (pw-8)/2, float32(8)
		if on {
			dx, dw = 5, 20
		}
		dot := ui.Box(c).Absolute().Left(dx).Top(8).Size(dw, 8).Opacity(float32(op)).PassThrough()
		if turn != 0 {
			dot.TransformOrigin(0.5, 0.5).Rotate(float32(turn))
		}
		// POI: the pip is the avatar's state light, a square in its colour (skin_poi.go · poiLight).
		poiLit := k.machineBar() && (st == "working" || st == "waiting" || st == "failed" || st == "done" || st == "monitoring")
		dot.Draw(func(p *ui.Painter, d ui.Rect) {
			switch {
			case on:
				p.Fill(d, k.Ink, k.RF(4)) // .cr-deck-pip.agent.on::before: a pill in ink, whatever its state
			case poiLit:
				p.Fill(d, k.ledColor(st), 0)
			case st == "waiting" || st == "failed":
				p.Fill(d, k.Wait, k.RF(4))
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
		})
	})
}

// prompt is the global prompt at the foot (prompt/GlobalPrompt.tsx, prompt_box.go):
// an agent's full view holds it open.
func (s *Store) prompt(c *ui.Context, k Ink, a *FleetAgent, w, h float64) {
	s.pr.pinned = true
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
