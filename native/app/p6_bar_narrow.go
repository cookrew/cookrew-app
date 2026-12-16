package app

import "github.com/egoist/mygo/ui"

// The bar on a phone (zoom.css · @media (max-width: 700px), 520px, 400px;
// bar-groups.css · @media (max-width: 700px); prompt-face.css · @media
// (max-width: 400px); phone-type.css · .zv-stops button). The zoom control
// takes what the pill leaves; the stop you are on keeps its word, the others
// wear the header's marks at 32 (the machine, the workspace) on the narrowest
// phones; a group with faces drops its word (it stays its stop's name) and
// shows three, the next 12 over each, and its "+N".

// p6NarrowW is the widest window the bar is a phone's in (@media (max-width: 700px)).
const p6NarrowW = 700

// p6FaceStep is how far each agent's face stands from the one before it in a
// group (bar-groups.css · .zv-gf + .zv-gf: −10 on a desk, −12 on a phone).
func (s *Store) p6FaceStep() float32 {
	if s.p6.narrow {
		return 12
	}
	return 14
}

// p6ItemStep is the same for an artifact's page (−24 on a desk, −26 on a phone).
func (s *Store) p6ItemStep() float32 {
	if s.p6.narrow {
		return 10
	}
	return 12
}

// p6PhoneWord is a stop's word on a phone: 11 px mono, 0.02 em apart (phone-type.css).
func p6PhoneWord(c *ui.Context, label string) float32 {
	w, _ := c.MeasureText(0, ui.Span{Text: Caps(label), Font: Mono, Size: 11})
	return w + float32(len([]rune(label)))*0.22
}

// p6BarNarrow lays the stops and the groups in ctlW, as Chrome's flex does:
// each at its content's size, what is left given to the ones that grow (the
// stop you are on, the groups twice as much), the groups' share
// split evenly between them.
func (s *Store) p6BarNarrow(c *ui.Context, k Ink, ctlW, stageW float32) {
	s.m17.ensure()
	size := 3 // a phone shows three (bar-inbox.ts · groupSize)
	if stageW >= 760 {
		size = m17GroupSize
	}
	faces := s.m17HeldFaces(s.p6AgentFaces()) // the open card's face held
	items := s.m17HeldItems(s.m17ArtifactInbox())
	ritems := s.p7HeldRemoteItems(s.m17RemoteItems()) // the open card's face held
	aStart, aEnd, aMore, aMoreLabel := p6Coin(len(faces), size, s.p6.agentPage)
	iStart, iEnd, iMore, iMoreLabel := p6Coin(len(items)+len(ritems), size, s.p6.itemPage)
	shownFaces := faces[aStart:aEnd]
	icons := stageW <= 400

	coinW := func(more string) float32 {
		if more == "" {
			return 0
		}
		w, _ := c.MeasureText(0, ui.Span{Text: more, Font: Mono, Size: 10, Weight: 600})
		return max(24, w+8) + 3
	}
	group := func(label string, n int, w, step float32, more string) float32 {
		if n == 0 {
			return p6PhoneWord(c, label) + 4
		}
		return 6 + w + float32(n-1)*step + 4 + coinW(more)
	}
	type stopAt struct {
		label string
		stop  Stop
		icon  string
		w     float32
		grows bool
	}
	stops := []*stopAt{{label: "devices", stop: StopDevices, icon: "device"}, {label: "workspaces", stop: StopWorkspaces, icon: "canvas"}}
	if agentsDockOn {
		stops = nil
	}
	for _, st := range stops {
		if s.stop != st.stop && icons {
			st.w = 32
			continue
		}
		st.w, st.grows = p6PhoneWord(c, st.label)+4, true
	}
	itemsW := group("artifacts", iEnd-iStart, 36, 10, iMore)
	agentsW := group("agents", len(shownFaces), 24, 12, aMore)
	groupsW := itemsW + 2 + agentsW
	// The groups grow twice as fast as a stop at every width: bar-groups.css's
	// .zv-groups (flex: 2 1 auto) loads after zoom.css's phone rule and wins it.
	groupsGrow := float32(2)
	grow := groupsGrow
	used := groupsW + 6 + 2*2
	for _, st := range stops {
		used += st.w
		if st.grows {
			grow++
		}
	}
	if free := ctlW - used; free > 0 {
		for _, st := range stops {
			if st.grows {
				st.w += free / grow
			}
		}
		share := free * groupsGrow / grow
		groupsW += share
		itemsW += share / 2
		agentsW += share / 2
	}

	ui.Row(c).Width(ctlW).Gap(2).AlignItems(ui.Center).Children(func() {
		for _, st := range stops {
			st := st
			bg, fg := k.stopColors(s.stop == st.stop)
			tapFeel(ui.Box(c).Width(st.w).Height(28).AlignItems(ui.Center).Justify(ui.Center).Background(bg).Radius(k.R(999)).Children(func() {
				if !st.grows {
					k.CrGlyph(c, st.icon, fg, 15)
					return
				}
				ui.Text(c, Caps(st.label)).Font(Mono).FontSize(11).LetterSpacing(0.22).TextColor(fg).NoWrap().Padding(0, 0, 1, 0)
			}).Key("stop-"+st.label).Label(st.label).OnClick(func() { s.goStop(st.stop) }), k.Ink, k.R(999))
		}
		ui.Row(c).Width(groupsW).Margin(0, 0, 0, 6).Height(28).Gap(2).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Absolute().Left(-2).Top(-2).Right(-2).Bottom(-2).Radius(k.R(999)).Border(1, k.Hair2).HitTest(p6NoHit)
			s.p6GroupNarrow(c, k, "artifacts", StopArtifacts, itemsW, iEnd-iStart, iMore, iMoreLabel, func() { s.p6.itemPage++ }, func() {
				s.m17ArtifactFaces(c, k, items, ritems, iStart, iEnd)
			})
			s.p6GroupNarrow(c, k, "agents", StopAgents, agentsW, len(shownFaces), aMore, aMoreLabel, func() { s.p6.agentPage++ }, func() {
				s.attentionStack(c, k, shownFaces)
			})
		})
	})
}

// p6GroupNarrow is a group on a phone: empty, its word in the middle; with
// faces, its stop is a 6 wide sliver before them (the word stays its name).
func (s *Store) p6GroupNarrow(c *ui.Context, k Ink, label string, stop Stop, w float32, n int, more, moreLabel string, turn func(), faces func()) {
	bg, fg := k.stopColors(s.stop == stop)
	tapFeel(ui.Row(c).Width(w).Height(28).AlignItems(ui.Center).Radius(k.R(999)).Background(bg).Children(func() {
		if n == 0 {
			ui.Text(c, Caps(label)).Font(Mono).FontSize(11).LetterSpacing(0.22).TextColor(fg).NoWrap().Grow(1).TextAlign(ui.Center).Padding(0, 0, 1, 0).IgnoreInput(true)
			return
		}
		// The sliver and the faces' box are the pill's: a finger on them is on it, not aimed at the
		// nearest face (touch_aim_test.go).
		ui.Box(c).Width(6).Height(28).HitTest(p6NoHit)
		ui.Box(c).PaddingEnd(4).HitTest(p6NoHit).Children(faces)
		if more != "" {
			tapFeel(ui.Text(c, more).Font(Mono).FontSize(10).FontWeight(600).TextColor(k.Ink).NoWrap().
				Height(24).MinWidth(24).Padding(0, 4).Margin(0, 3, 0, 0).TextAlign(ui.Center).LineHeight(2.1).
				Radius(k.R(999)).Background(k.Paper2).Border(1.5, k.Hair2).ZIndex(45).
				Key("group-more-"+label).Label(moreLabel).Tooltip(moreLabel).OnClick(turn), k.Ink, k.R(999))
		}
	}).Key("group-"+label).Label(label).OnClick(func() {
		if stop == StopArtifacts {
			s.showShelf() // no artifacts page: its own door opens the Shelf (store.go)
			return
		}
		s.goStop(stop)
	}), k.Ink, k.R(999))
}
