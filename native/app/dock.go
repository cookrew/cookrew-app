package app

import (
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// The zoom's controls at the foot of the stage (zoom.css · .zv-controls): the
// way back, the stops (devices, workspaces), the two groups of the open
// workspace (artifacts, agents with the faces that want you), and the new
// agent's slot. A pill 46 high, 14 above the stage's foot, centred.

const (
	dockH       = 46
	dockNarrowH = 44
	dockBottom  = 14
)

// Both rows trade the same slot. MyGo paints the departing row as an inert copy.
func dockMotion(c *ui.Context, offset float32) ui.ElementTransition {
	duration := 180 * time.Millisecond
	if c.Preferences().ReduceMotion {
		duration = -1
	}
	return ui.ElementTransition{
		Duration: duration, Ease: ui.CubicBezier(0.2, 0.8, 0.2, 1),
		Colors: true, // Animate the handoff, not geometry changes within a row.
		Enter:  &ui.Motion{Y: offset}, Exit: &ui.Motion{Y: offset},
	}
}

// barCardPins: the bar's card of this workspace's agent is what aims the box (promptViewed).
// The card carries its own reply, and its face stays in the bar for the second tap
// (its full view), so that pin alone keeps the bar.
func (s *Store) barCardPins() bool {
	b := s.m17.bar
	return s.pr.pinned && b != nil && b.Kind == "agent" && !b.Away && b.Machine == ""
}

// promptShown is whether the box holds the dock's slot in place of the bar. The merged dock
// opens it only when asked (its face, ⏎, a Reply): an agent it speaks to shows on the face.
func (s *Store) promptShown() bool {
	if dockMergedOn {
		return s.pr.open
	}
	return s.pr.open || (s.pr.pinned && !s.barCardPins())
}

func (s *Store) dock(c *ui.Context, k Ink, stageW, stageH float32) {
	// The other machines' logs are read while a bar is on show (remote-hitl.ts).
	s.m17RemotePump()
	// An agent in the box holds it open over the bar (prompt-fold.ts · boxFold); let go, it may fold.
	if to, _ := s.promptTo(); to != "" {
		s.pr.pinned = true
	} else if s.pr.pinned {
		s.pr.pinned, s.pr.open = false, false
	}
	// Folded, Enter or a pasted picture opens it (p1_prompt_opens.go).
	s.p1FoldedKeys(c)
	s.p6.narrow = stageW <= p6NarrowW
	s.m17ArtifactsStart()
	if dockMergedOn {
		// One slot (dock_merged.go): the box takes all of it, else the capsule does.
		// An agent in full in the Active column opens the box for it, and the box speaks to it (full_active.go).
		s.fullBoxSync()
		if s.oneBarOn() {
			// The chat page's box is the slot, the capsule's icons at its head (owner 12-17:
			// 把待办胶囊和输入框合并): always there, an icon's list rising over it. The same bar
			// in an agent's full view (full_active.go · oneBarOn).
			s.pr.open = true
			d := s.dockPending()
			if s.p6.pending != "" && c.Shortcut(0, ui.KeyEscape) {
				s.p6.pending = ""
			}
			if s.p6.pending != "" {
				ui.Box(c.Key("dock-pending-veil")).Absolute().Left(0).Top(0).Right(0).Bottom(0).ZIndex(39).
					OnClick(func() { s.p6.pending = "" })
				s.dockPendingList(c, k, d, stageH)
			} else {
				steadyGap(c)
				steadyGap(c)
			}
			s.globalPrompt(c, k, float64(stageW), float64(stageH), float64(stageH)-dockH-dockBottom).ZIndex(40)
			return
		}
		if s.promptShown() {
			s.railPip.haveBar, s.p6.pending = false, ""
			s.globalPrompt(c, k, float64(stageW), float64(stageH), float64(stageH)-dockH-dockBottom).
				Transition(dockMotion(c, 6))
			return
		}
		s.dockMerged(c, k, stageW, stageH)
		return
	}
	// As in the Console, the prompt replaces the navigation at the foot of the stage. On the
	// Agents chat page the bar keeps its place above the box: its HITL box is where the agents
	// that need you wait (owner 12-10: 我们本来就有 artifacts / agents 的 HITL Box).
	shown := s.promptShown() || s.agentsChatOn()
	barBottom := float32(dockBottom)
	if shown {
		// No bar on show: a finished picture flies to its own foot (rail_pip.go). The bar's
		// paint sets this again once it is back, so it is only cleared here.
		s.railPip.haveBar = false
		s.globalPrompt(c, k, float64(stageW), float64(stageH), float64(stageH)-dockH-dockBottom).
			Transition(dockMotion(c, 6))
		if !s.agentsChatOn() {
			return
		}
		barBottom += dockH + 8
	}

	navMotion := dockMotion(c, -6)
	if s.p6.narrow {
		// The phone gives the groups the full width, with an 8 px inset on each side.
		ctlW := stageW - 16 - 5 - 6 - 34 - 6 - 6 - 43
		barBG, barInk := k.Card, k.Hair2
		if k.darkStrip() {
			barBG, barInk = k.stripBG(), k.Gold
		}
		bar := ui.Row(c.Key("stage-dock-narrow")).Absolute().Bottom(barBottom).Left(8).Right(8).Height(dockNarrowH).Padding(0, 6, 0, 5).Gap(6).AlignItems(ui.Center).
			Background(barBG).Radius(k.R(22)).InsetShadow(0, 0, 0, 1, barInk).Transition(navMotion)
		if k.darkStrip() {
			bar = k.Panel(bar, "dock")
		}
		if !k.darkStrip() {
			bar = bar.Shadow(0, 8, 24, 0, k.shadow(k.Shadow))
		}
		bar.Children(func() {
			back := ui.Box(c).Size(34, 34).Radius(k.R(17)).Background(k.Paper).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, "‹").Font(k.face()).FontSize(20).FontWeight(600).TextColor(k.Ink)
			})
			if k.VI != nil {
				back = k.control(back)
			}
			tapFeel(back.Key("zoom-out").Label("Zoom out").OnClick(s.zoomOut), k.Ink, k.R(17))
			s.p6BarNarrow(c, k, ctlW, stageW)
			ui.Row(c).AlignItems(ui.Center).Children(func() {
				ui.Box(c).Size(1, 20).Margin(0, 7, 0, 1).Background(k.Hair2)
				s.promptFaceView(c, k, "prompt-face")
			})
		})
		return
	}
	// Stage pages can add or remove siblings while the pointer is down.
	row := ui.Row(c.Key("stage-dock")).Absolute().Bottom(barBottom).Left(float32(s.roleRailShown)).Right(float32(s.railShown)).Justify(ui.Center).Transition(navMotion).
		Draw(func(_ *ui.Painter, r ui.Rect) { s.p6.rowX, s.p6.rowW = r.X, r.W }).Children(func() {
		barBG, barInk := k.Card, k.Hair2
		if k.darkStrip() {
			barBG, barInk = k.stripBG(), k.Gold
		}
		bar := ui.Row(c).Height(dockH).Padding(0, 6).Gap(10).AlignItems(ui.Center).Background(barBG).Radius(k.R(999)).
			InsetShadow(0, 0, 0, 1, barInk)
		navigate := func(_ *ui.Painter, r ui.Rect) {
			s.p6.navX = s.p6.rowX + (s.p6.rowW-r.W)/2
			// Where a finished picture flies to (rail_pip.go): the bar's artifacts group.
			s.railPip.barX, s.railPip.barY, s.railPip.barW, s.railPip.barH, s.railPip.haveBar = float64(r.X), float64(r.Y-s.headH()), float64(r.W), float64(r.H), true
		}
		if k.darkStrip() {
			// The frame's strip on POI; on Glass the dock is one of the theme's glass layers.
			bar = k.Panel(bar, "dock", navigate)
		} else {
			bar = bar.Draw(navigate)
		}
		if !k.darkStrip() {
			bar = bar.Shadow(0, 8, 24, 0, k.shadow(k.Shadow))
		}
		bar.Children(func() {
			// Back: one stop out.
			back := ui.Box(c).Size(34, 34).Radius(k.R(17)).Background(k.Paper).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, "‹").Font(k.face()).FontSize(20).FontWeight(600).TextColor(k.Ink)
			})
			if k.VI != nil {
				back = k.control(back)
			}
			tapFeel(back.Key("zoom-out").Label("Zoom out").OnClick(s.zoomOut), k.Ink, k.R(17))
			// The stops and the two groups (p6_bar.go · BarGroups.tsx).
			s.p6Bar(c, k)
			// The face's slot: a 1×20 hairline, 1 before it and 7 after (prompt-face.css ·
			// .zv-face-slot::before), then the prompt, folded into the face of whoever
			// the words go to (PromptFace.tsx).
			ui.Row(c).AlignItems(ui.Center).Children(func() {
				ui.Box(c).Size(1, 20).Margin(0, 7, 0, 1).Background(k.Hair2)
				s.promptFaceView(c, k, "prompt-face")
			})
		})
	})
	// A press on the bar keeps the bar's card: its faces' own taps decide (BarCards.tsx · KEEPS).
	s.m17.barKeeps = append(s.m17.barKeeps, row)
}

// attentionStack is the faces in the agents group: everyone who wants the
// owner, in the inbox's one order (p6_bar.go · p6AgentFaces), this page of
// them (zoom.css · .zv-group-stack). A face opens its card above the bar
// (m17_bar.go · BarCards.tsx).
func (s *Store) attentionStack(c *ui.Context, k Ink, faces []p6Face) {
	if len(faces) == 0 {
		steadyGap(c)
		return
	}
	step := s.p6FaceStep()
	w := 24 + float32(len(faces)-1)*step
	// Above the stage's own outside-press veil (stop_crew.go, ZIndex 40): a face
	// stays pressable while a card is up, and a second press goes to its full view.
	// The stack itself takes no pointer, its faces do: a finger between two faces is on the
	// group under them, as the mouse is (touch_aim_test.go).
	shift := s.p6NavShift(s.p6.stackX)
	// What the coins' letters are pulled back by: the nav's snap (p6Badge); a phone's bar has none.
	back := -shift
	if s.p6.narrow {
		back = 0
	}
	ui.Box(c).Size(w, 24).ZIndex(45).HitTest(p6NoHit).Draw(func(p *ui.Painter, r ui.Rect) { s.p6.scale, s.p6.stackX = p.Scale(), r.X }).Children(func() {
		ui.Box(c).Absolute().Left(0).Top(0).Size(w, 24).HitTest(p6NoHit).Translate(shift, 0).Children(func() {
			// The faces' svgs rasterized at the shift itself, not moved by it (p8_face_bake.go).
			s.p6.bake = shift
			defer func() { s.p6.bake = 0 }()
			for i, f := range faces {
				// A paper coin with a 1.5 hairline, the next 10 over it (bar-groups.css · .zv-gf).
				el := k.facePlate(c, 24, s.p6Border(1.5), k.Hair2).Absolute().Left(float32(i) * step).Top(0)
				if e := f.remote; e != nil {
					key := m17RemoteFaceKey(e.MachineID, e.AgentID)
					label := m17RemoteAgentLabel(*e)
					status := "done"
					if e.Why == "waiting" {
						status = "waiting"
					}
					el.Key("rface-" + key).Label(label).Tooltip(strings.ReplaceAll(label, ", ", " · "))
					face := f
					tapFeel(el.OnClick(func() { s.m17TapRemoteAgent(face) }), k.Ink, k.R(12))
					el.Draw(func(_ *ui.Painter, r ui.Rect) {
						s.m17.face[key] = rect{float64(r.X), float64(r.Y - s.headH()), float64(r.W), float64(r.H)}
						s.m17.faceSeen[key] = true
					})
					el.Children(func() {
						s.p6FaceAt(c, func() {
							s.avatarLive(c, FaceOf(e.AgentID, e.Harness, status, e.Orch, "regular"), 22, status, s.p6FaceNow())
						})
						if e.Why == "waiting" {
							p6Dot(c, k)
						}
						m17RemoteMarks(c, k, e.WorkspaceIcon, e.WorkspaceName, e.MachineName, 12, back)
					})
					continue
				}
				label := f.a.Name + ", " + map[bool]string{true: "needs you", false: "replied"}[f.a.Phase == "waiting"]
				if f.where != "" {
					label += ", in " + f.where
				}
				id := f.a.ID
				away := f.isAway
				face := f
				el.Key("face-" + id).Label(label).Tooltip(strings.ReplaceAll(label, ", ", " · "))
				tapFeel(el.OnClick(func() { s.m17TapAgent(face) }), k.Ink, k.R(12))
				if s.agentTakesDrops(el, id, f.a.Name) {
					el.Border(2, k.Gold)
				}
				el.Draw(func(_ *ui.Painter, r ui.Rect) {
					// Faces are drawn in window coordinates: the card stands in the stage's.
					s.m17.face[id] = rect{float64(r.X), float64(r.Y - s.headH()), float64(r.W), float64(r.H)}
					s.m17.faceSeen[id] = true
				})
				el.Children(func() {
					// It moves as the crew's does (AgentFace.tsx · InkAvatar): a waiting face blinks.
					given := InkStatus(f.a.Phase)
					st := s.faceStatus(f.a.ID, given)
					s.p6FaceAt(c, func() {
						s.avatarLive(c, FaceOf(f.a.ID, f.a.Harness, st, f.a.Orch, "regular"), 22, st, s.p6FaceNow())
						s.faceMarks(c, k, f.a.ID, given, 22, "regular")
					})
					if f.a.Phase == "waiting" {
						p6Dot(c, k)
					}
					if away {
						p6Badge(c, k, f.icon, f.where, back)
					}
				})
			}
		})
	})
}

// p6FaceAt puts a 22 face in a 24 coin as Chrome's grid centres it: 1 in from
// the coin's edge whatever its border (b + (24 − 2b − 22) / 2). MyGo's
// absolutes stand inside the border, so that is 1 − b from there.
func (s *Store) p6FaceAt(c *ui.Context, face func()) {
	at := 1 - s.p6Border(1.5)
	// What a face draws takes no pointer, all the way in (touch_aim_test.go): a finger on it is on the face.
	ui.Box(c).Absolute().Left(at).Top(at).Size(22, 22).IgnoreInput(true).Children(face)
}

// p6Dot is the waiting face's dot (bar-groups.css · .zv-gf-dot): 7 across, 2 past its top right, ringed in paper.
func p6Dot(c *ui.Context, k Ink) {
	ui.Box(c).Absolute().Right(-2).Top(-2).Size(7, 7).Radius(k.R(3.5)).Background(k.Wait).Shadow(0, 0, 0, 1.5, k.shadow(k.Paper)).IgnoreInput(true)
}

// m17ArtifactFaces is the artifacts group's stack: what agents changed and no
// one has looked at, newest first, then the other machines' news, this page
// of them (bar-inbox.ts · groupSize). A face opens its card; the card's Open shows it.
func (s *Store) m17ArtifactFaces(c *ui.Context, k Ink, shown []m17Artifact, remote []m17RemoteItem, start, end int) {
	n := end - start
	if n <= 0 {
		return
	}
	// An artifact's face is its page, 36 by 24, the next 24 over it (bar-groups.css · .zv-gf.item).
	istep := s.p6ItemStep()
	iw := 36 + float32(n-1)*istep
	ishift := s.p6NavShift(s.p6.itemsX)
	if s.p6.narrow {
		ishift = 0 // a phone's artifacts stand on the window's pixels (P6's measure)
	}
	ui.Box(c).Size(iw, 24).ZIndex(45).HitTest(p6NoHit).Draw(func(p *ui.Painter, r ui.Rect) { s.p6.scale, s.p6.itemsX = p.Scale(), r.X }).Children(func() {
		ui.Box(c).Absolute().Left(0).Top(0).Size(iw, 24).HitTest(p6NoHit).Translate(ishift, 0).Children(func() {
			for j := start; j < end; j++ {
				i := j - start
				if j < len(shown) {
					a := shown[j]
					label := map[bool]string{true: "Browser", false: "Note"}[a.Kind == "browser"] + ": " + a.Title + ", " + a.WorkspaceName + ", new"
					el := ui.Box(c).Absolute().Left(float32(i)*istep).Top(0).Size(36, 24).Radius(k.R(4)).
						Clip().Key("bar-item-face-" + a.ID).Label(label)
					if a.Kind != "note" {
						el.Shadow(0, 1, 4, 0, k.shadow(ui.RGBA(0, 0, 0, 0.18))) // a note's clip takes its shadow (p6ItemPage)
					}
					tapFeel(el.OnClick(func() { s.m17TapItem(a) }), k.Ink, k.R(4))
					if s.railPipHolds(a.ID) {
						// Its picture is still up or flying here: the face shows as it lands (rail_pip.go).
						el.Opacity(0)
					}
					el.Draw(func(_ *ui.Painter, r ui.Rect) {
						s.m17.face[a.ID] = rect{float64(r.X), float64(r.Y - s.headH()), float64(r.W), float64(r.H)}
						s.m17.faceSeen[a.ID] = true
					})
					el.Children(func() { p6ItemPage(c, k, a.ID, a.Kind) })
					continue
				}
				e := remote[j-len(shown)]
				key := m17RemoteFaceKey(e.MachineID, e.ID)
				label := m17RemoteItemLabel(e)
				el := ui.Box(c).Absolute().Left(float32(i)*istep).Top(0).Size(36, 24).Radius(k.R(4)).
					Key("ritem-face-" + key).Label(label).Tooltip(strings.ReplaceAll(label, ", ", " · "))
				if e.Kind != "note" {
					el.Shadow(0, 1, 4, 0, k.shadow(ui.RGBA(0, 0, 0, 0.18))) // a note's clip takes its shadow (p6ItemPage)
				}
				tapFeel(el.OnClick(func() { s.m17BarOpenRemote("item", key, e.MachineID, e.ID, s.m17.face[key], s.m17.faceSeen[key], e.At) }), k.Ink, k.R(4))
				el.Draw(func(_ *ui.Painter, r ui.Rect) {
					s.m17.face[key] = rect{float64(r.X), float64(r.Y - s.headH()), float64(r.W), float64(r.H)}
					s.m17.faceSeen[key] = true
				})
				el.Children(func() {
					p6ItemPage(c, k, e.ID, e.Kind)
					m17RemoteMarks(c, k, e.WorkspaceIcon, e.WorkspaceName, e.MachineName, 4, -ishift)
				})
			}
		})
	})
}

// p6ItemPage is an artifact's page at a face's size, without its words
// (ZoomParts.tsx · Page words={false}): a browser's tint band over paper, a
// note's sheet.
func p6ItemPage(c *ui.Context, k Ink, id, kind string) {
	if kind == "browser" {
		ui.Column(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).Background(k.GlassCard()).Radius(k.R(4)).Children(func() {
			ui.Box(c).Height(5).Background(k.tintFill(id))
		})
		// .zv-th::before: the hairline over the picture, inset 1px at its radius.
		ui.Box(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).Radius(k.R(4)).InsetShadow(0, 0, 0, 1, k.Hair2).IgnoreInput(true)
		return
	}
	// .zv-th.note: the card's paper at the face's radius 4, clipped at a 10px
	// folded corner (the fold in hair2); .zv-th::before's 1px hair inside its
	// edge, the clip taking its corner; the note's two rules (.zv-nt i: 6 in, at
	// 15 and 21). The clip takes the face's shadow with it.
	ui.Box(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).IgnoreInput(true).Draw(func(p *ui.Painter, r ui.Rect) {
		const q = 0.5523
		sheet := func(path *ui.Path, in, rad float32) {
			x, y, w, h := r.X+in, r.Y+in, r.W-2*in, r.H-2*in
			path.MoveTo(r.X+r.W-10, y).LineTo(x+rad, y).CubeTo(x+rad-rad*q, y, x, y+rad-rad*q, x, y+rad).
				LineTo(x, y+h-rad).CubeTo(x, y+h-rad+rad*q, x+rad-rad*q, y+h, x+rad, y+h).
				LineTo(x+w-rad, y+h).CubeTo(x+w-rad+rad*q, y+h, x+w, y+h-rad+rad*q, x+w, y+h-rad).
				LineTo(x+w, r.Y+10)
		}
		var fill ui.Path
		sheet(&fill, 0, 4)
		fill.Close()
		p.FillPath(&fill, k.Card)
		var ring ui.Path
		sheet(&ring, 0.5, 3.5)
		p.StrokePath(&ring, 1, k.Hair2)
		var fold ui.Path
		fold.MoveTo(r.X+r.W-10, r.Y).LineTo(r.X+r.W, r.Y+10).LineTo(r.X+r.W-10, r.Y+10).Close()
		p.FillPath(&fold, k.Hair2)
		for _, y := range []float32{15, 21} {
			p.Fill(ui.Rect{X: r.X + 6, Y: r.Y + y, W: r.W - 12, H: 1}, k.Hair2, 0)
		}
	})
}
