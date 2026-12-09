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
	s.deep.watchOn = false
	s.deep.arts.fl.clear() // floats belong to the full view they were made in (arts_float.go)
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
	sw, sh := w-2*deckInset, h-deckInset-deckFoot

	// The card in front moves with the deck's offset; its neighbours come in beside it (p1_deck_preview.go).
	s.p1DeckCards(c, k, crew, w, h, sw, sh, func() {
		if sub := s.frontSub(crew); sub != nil {
			// A subagent in front: its own sheet, read-only (stage/SubagentSheet.tsx).
			s.subagentSheet(c, k, a, *sub, sw, sh)
		} else {
			s.agentSheet(c, k, a, status, sw, sh)
		}
	})
	s.fullWhere(c, k, crew, w, h, sh)
}

// agentSheet is the agent's own sheet: its head, its body and its artifacts.
func (s *Store) agentSheet(c *ui.Context, k Ink, a *FleetAgent, status string, sw, sh float64) {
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
			sheet = sheet.Background(k.Card).Radius(k.R(16))
		}
		sheet = sheet.InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 14, 40, 0, k.shadow(k.Shadow))
	}
	At(sheet.Children(func() {
		if poi {
			poiHead(c, k, f(sw), 65)
		}
		// Under the head, the grip a drag pages the deck by (use-deck-swipe.ts · MOUSE_FROM .zv-fv-head).
		s.p1DeckGrip(c, a.ID, f(sw), 65)
		// Its head: face, name and state, the tools, and the ×.
		// Keyed as it is made: its drop state is read before the children are (prompt_give.go).
		face := At(ui.Box(c.Key("full-face-"+a.ID)).Size(46, 46).Radius(k.R(23)).Children(func() {
			s.agentFace(c, k, a.ID, a.Harness, status, a.Orch, 46, weightFor(46))
		}), 15, 11)
		if s.agentTakesDrops(face, a.ID, a.Name) {
			face.Border(2, k.Gold)
		}
		s.cardMenuPress(face, a.ID)
		// On narrow sheets the activity word needs the space below the tools.
		activityBelowTools := sw < 520 && len(s.monsOf(a.ID)) > 0
		// Its field or refusal over the head's foot and the body under it.
		who := ui.Column(c)
		if s.nameOpen(a.ID, nameAtFull) {
			who.ZIndex(5)
		}
		At(who.Children(func() {
			// The head's name renames in place (NameHost · menu: ⋯ → Rename lands here too).
			s.nameHostWith(c, head, nameAtFull, a.ID, a.Name, nameLook{faceFont, 21, 600, titleInk, f(sw - 73 - 260)}, nil, func(shown string) ui.Element {
				return ui.Text(c, shown).Font(faceFont).FontSize(21).FontWeight(600).LetterSpacing(0.21).LineHeight(1.15).TextColor(titleInk).SingleLine().Width(f(sw - 73 - 260))
			})
			if !activityBelowTools {
				s.stateWord(c, head, a, status)
			}
		}), 73, 10)
		s.fullTools(c, head, a, sw)
		if activityBelowTools {
			At(ui.Column(c).Width(f(sw-88)).Clip().Children(func() {
				s.stateWord(c, head, a, status)
			}), 73, 49)
		}
		At(ui.Box(c).Size(22, 22).Radius(k.R(min(11, bodyRadius))).Background(head.Card).Border(1, head.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(14).TextColor(head.Muted)
		}), sw-31, 9).Key("full-del").Label("Remove " + a.Name).OnClick(func() { s.closing, s.closeErr = a.ID, "" })

		// full-views.css · .zv-fv-head's border-bottom: a hairline at the head's foot (y 65 of the sheet).
		if !poi {
			At(ui.Box(c).Size(f(sw), 1).Background(k.Hair).PassThrough(), 0, 65)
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
		bw, bh := f(sw-14)-aw, f(sh-69)-f(rowH)
		// A served session's line over the body (p2_served.go): the body starts under it.
		bodyY := 66.0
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
				ui.Text(c, "The terminal cannot start here: "+t.Err.Error()).Font(Mono).FontSize(12).TextColor(k.Muted).Wrap().Padding(16)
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
			s.agentArtifacts(c, k, a, 0, f(sh-3)-f(rowH), f(sw), f(rowH), true)
		} else {
			s.agentArtifacts(c, k, a, f(sw-1)-aw, 66, aw, f(sh-69))
		}
		// The cards pulled out of it, over the transcript (arts_float.go).
		s.artFloats(c, k, a)
		s.monitorsPanel(c, k, a, f(sw), activityBelowTools)
		s.secretMaker(c, k, a, 74, 54)
	}), deckInset, deckInset).Key("full-sheet")
}

// fullWhere is the place it was opened from, the pager, and the prompt.
func (s *Store) fullWhere(c *ui.Context, k Ink, crew []FleetAgent, w, h, sh float64) {
	a, _ := s.fullAgent()

	// Where it was opened from, at the top (zoom.css · .zv-controls at the full stop). At a
	// phone's width the header's round ‹ is the way back (p6PhoneFullRoute); the pill would
	// cover the head's CHAT toggle (Test Line, 0.7.16), so it is not drawn.
	if w <= p6NarrowW {
		steadyGap(c)
	} else {
		s.fullWherePill(c, k, w)
	}

	// The pager: a pip for each agent, the one in front a pill.
	s.fullPager(c, k, crew, w, deckInset+sh+6)

	// The prompt.
	s.prompt(c, k, a, w, h)
}

// fullWherePill is the round ‹ and "agents", centred at the stage's top.
func (s *Store) fullWherePill(c *ui.Context, k Ink, w float64) {
	At(ui.Row(c).Height(36).Padding(4, 14, 4, 4).Gap(8).AlignItems(ui.Center).Radius(k.R(999)).Background(k.Card).Opacity(0.9).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.shadow(k.ShadowSm)).Children(func() {
		ui.Box(c).Size(28, 28).Radius(k.R(14)).Background(k.Paper).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "‹").Font(k.face()).FontSize(20).FontWeight(600).TextColor(k.Ink).LineHeight(1)
		}).Key("full-back").Label("Back to agents").OnClick(func() { s.openFull("") })
		ui.Text(c, "agents").Font(k.face()).FontSize(12).Italic().TextColor(k.InkSoft)
	}), w/2-52.4, 10).Key("full-where")
}

// fullTools is the head's tools: the look, a new note, browser or secret of
// this agent's, and its remote desktop.
func (s *Store) fullTools(c *ui.Context, k Ink, a *FleetAgent, sw float64) {
	room := s.p7CardRoom(a.ID, a.Name)
	var share func()
	var roomWidth float32
	if room != nil {
		if room.Room.Role == "owner" && s.p4ShareToWindow() {
			share = s.p4ReportShare
		}
		roomWidth = p7CardRoomToolsWidth(c, room.Room, share != nil)
	}
	At(ui.Row(c).Height(28).Gap(6).AlignItems(ui.Center).Children(func() {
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
			ui.Box(c).Size(48, 28).Radius(k.R(6)).Background(bg).InsetShadow(0, 0, 0, 1, ring).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, lookLabel[look]).Font(Mono).FontSize(10).LetterSpacing(1.4).TextColor(fg)
			}).Key("full-look").Label("Showing " + look + " — switch to " + nextLook(look)).OnClick(func() { s.look = nextLook(look) })
		}
		s.makeTool(c, k, a, "note", "fv-note")
		s.makeTool(c, k, a, "browser", "fv-browser")
		s.makeTool(c, k, a, "secret", "fv-secret")
		s.stageDeskTool(c, k)
	}), sw-233-float64(roomWidth), 20)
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
			ui.Text(c, glyph).Font(Mono).FontSize(13).TextColor(k.Ink)
		}).Key("pager-" + label).Label(label)
		if off {
			b.Opacity(.35)
		} else {
			b.OnClick(func() { s.p1DeckStep(d) })
		}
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
		ui.Row(c).Height(24).Padding(0, 4).Radius(k.R(13)).Background(k.Ink.Alpha(0.1)).Children(func() {
			for i, card := range deck {
				if card.kind == "sub" {
					s.subBead(c, k, deck, i, i == at)
					continue
				}
				i, a := i, s.crewAgent(crew, card.id)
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
							p.Fill(ui.Rect{X: d.X, Y: d.Y + 6, W: d.W, H: 2}, k.Gold, 0)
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
		})
		arrow("›", "Next", 1)
	}), w/2-(dotsW+2*24+12)/2, y)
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
