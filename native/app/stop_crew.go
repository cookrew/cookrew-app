package app

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"unicode/utf16"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// fitCam is zoom-camera.ts · deskCamera's fitAt: a box fitted to the stage.
func fitCam(b zoom.Box, w, h float64) cam {
	S := zoom.FitScale(b, w, h)
	return cam{S, w / 2, h/2 - b.CY*S}
}

func agentsOf(ws *FleetWorkspace) []zoom.Agent {
	out := make([]zoom.Agent, len(ws.Agents))
	for i, a := range ws.Agents {
		out[i] = zoom.Agent{ID: a.ID, Orch: a.Orch}
	}
	return out
}

// seatHead is the workspace's label over its crew and its artifacts: the
// seal with the crew's count, the name in capitals, the counts.
func (s *Store) seatHead(c *ui.Context, k Ink, ws *FleetWorkspace) ui.Element {
	return s.seatHeadWith(c, k, ws, true)
}

// seatHeadWith is seatHead; without its name and counts (only the seal), the caller draws them where Chrome does (p6_counts.go).
func (s *Store) seatHeadWith(c *ui.Context, k Ink, ws *FleetWorkspace, withCounts bool) ui.Element {
	return ui.Row(c).Gap(9).AlignItems(ui.Center).Children(func() {
		ui.Text(c, fmt.Sprint(len(ws.Agents))).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.OnSeal).
			Size(26, 26).TextAlign(ui.Center).LineHeight(1.85).Radius(k.R(3)).Background(k.SealFill)
		if !withCounts {
			return
		}
		ui.Text(c, k.caps(ws.Name)).Font(k.mono()).FontSize(10.5).LetterSpacing(k.track(2)).TextColor(k.Ink).NoWrap()
		ui.Box(c).Size(1, 18).Background(k.Hair2).Margin(0, 0, 0, 2)
		// .zv-grp .zv-tot: the hairline at its left edge, 10 in from it,
		// 8 between, 3 to a number, tracked 0.06em.
		countsSpaced(c, k, ws.Counts, 11, 8, 3, 0.66, true)
	})
}

// stopAgents is the crew (v = 1): the open workspace's agents in rows, its
// orchestrators on top, each a face, its name, and its things on its shoulder.
func (s *Store) stopAgents(c *ui.Context, k Ink, w, h float64) {
	ws := s.openWorkspace()
	if ws == nil {
		return
	}
	// A phone (ZoomView.tsx · narrow): the crew's width fills the screen, its
	// words are drawn at their size on screen (p6_crew_phone.go).
	narrow := p6Narrow(w)
	// The live agents stand as slips over a crew drawn at its own size (crew_slips.go).
	if s.agentsChatOn() {
		s.stopAgentsChat(c, k, ws, w, h, narrow)
		return
	}
	if s.slipsOn() {
		s.stopAgentsSlips(c, k, ws, w, h, narrow)
		return
	}
	ties := s.tiesOf(ws)
	crew := zoom.CrewOf(agentsOf(ws), narrow, s.crewCols, ties)
	// The crew as the hand arranged it, on the machine (crew_slots.go, zoom/slots.go).
	crew.At = zoom.WithSlots(zoom.AgentIDs(agentsOf(ws)), crew.At, s.crewSlotsOf(ws))
	s.crewDragFrame()
	defer s.crewDragDone(ws)
	s.roleFacesFrame()
	// Beside the roles rail (view.go, role_rail.go) the crew fits what is right of it;
	// everything else on the stop (the outside press, the light, an open card) keeps the whole w.
	rest := fitCam(crew.Box, w-s.crewLeft, h-s.crewTop)
	rest.Ox += s.crewLeft
	rest.Oy += s.crewTop
	if narrow {
		pc := zoom.P6PhoneCrew(crew, w, h-s.crewTop, 0)
		rest = cam{pc.S, pc.Ox, pc.Oy + s.crewTop}
	}
	K := s.m15Cam(StopAgents, rest)
	s.crewBody(c, k, ws, crew, ties, K, w, h, narrow, true, crew.Box)
}

// crewBody draws the crew through camera K: its ground, its light, its head, each face with its
// name, role and things, and an open card. The old stop fits it to the stage; the slips' stop
// draws it at its own size under the slips (crew_slips.go).
// head: it draws its own head over its top row (the slips' page draws it over the slips); land is
// how far its ground reaches (the slips' page lays it under the slips too).
func (s *Store) crewBody(c *ui.Context, k Ink, ws *FleetWorkspace, crew zoom.Crew, ties []zoom.Tie, K cam, w, h float64, narrow, head bool, land zoom.Box) {
	ground(c, k, K, land, 0.55)
	// The crew's ties as light, under the faces (⋯ → Agent light; crew_light.go).
	fold, tieIn := s.crewFold(crew.At, ties)
	if !s.slipsOn() {
		s.crewLight(c, k, K, w, h, crew.At, ties, fold, tieIn)
	}
	top := 0.0
	for _, p := range crew.At {
		top = math.Min(top, p.Y)
	}
	if !head {
	} else if narrow {
		l := zoom.P6CrewLabelAt(crew, true, 1/K.S)
		At(s.p6PhoneLabel(c, k, ws), K.X(l.X), K.Y(l.Y))
	} else {
		// The seal stands 1.2 over the group's edge (24 in the flow, drawn 26.4); the counts from the group's own origin.
		At(s.seatHeadWith(c, k, ws, false), K.X(-crew.Box.W/2+70)-1.2, K.Y(top-90)-1.1)
		s.p6HeadTail(c, k, ws, K.X(-crew.Box.W/2+70), K.Y(top-90), K)
	}
	// A name: 15 on a desk at the camera's scale; 11 on screen on a phone, cut
	// before its neighbour's (scene-words.ts · nameMax).
	nameSize, nameW := K.L(15), K.L(200)
	if narrow {
		nameSize = 11
		nameW = float32(max(40, min(180, (zoom.COL*K.S-8)*15/11)) * 11 / 15)
	}

	// The keys walk the crew as it stands on screen, row by row (agent_keys.go · readingOrder).
	ids := make([]string, len(ws.Agents))
	for i, a := range ws.Agents {
		ids[i] = a.ID
	}
	local := s.localID()
	for _, id := range readingOrder(ids, func(id string) (float64, float64, bool) {
		p, ok := crew.At[id]
		return p.X, p.Y, ok
	}) {
		p := crew.At[id]
		face := 64 * K.S
		s.ak.add(dvSpot{Machine: local, Workspace: ws.ID, Agent: id, Local: true}, rect{K.X(p.X) - face/2, K.Y(p.Y) - face/2, face, face})
	}

	hovered := ""
	for _, a := range ws.Agents {
		p := crew.At[a.ID]
		// On the way between stops the frame may put the face elsewhere: out of
		// the open workspace's fan on the machine, or back into it (m15_tween.go).
		per := 1.0
		inRow := true
		// The fold round a hovered face carries the others where their place on it lies (crew_light.go).
		fa := zoom.FoldedAgent{K: 1, Back: 1}
		if f := s.m15FaceOf(a.ID, K); f != nil {
			p, per, inRow = zoom.Pos{X: f.X, Y: f.Y}, f.S, false
		} else if at, dragged := s.crewDragged(a.ID, p, K); dragged {
			// Dragged: it stands where the pointer took it, lifted over the rest.
			p, per = at, 1.08
		} else {
			fa = fold.Agent(a.ID, p)
			p, per = zoom.Pos{X: p.X + fa.DX, Y: p.Y + fa.DY}, fa.K
		}
		back := float32(fa.Back)
		cx, cy := K.X(p.X), K.Y(p.Y)
		status := s.statusOf(a)
		face := K.L(64 * per)
		inked := s.faceStatus(a.ID, status)
		word, _ := s.shownWord(a.ID, status, StatusWord(status))
		// What the fold lifts casts its shadow on the page below it, the higher the further and softer (zoom.css · .zv-av, --zv-lift).
		lift := float32(math.Round(fa.Lift*20)/20) * face / 64
		// The face's own cell draws POI's card (skin_poi.go · faceCard); the plate is the other skins'.
		avBox := ui.Box(c).Size(face, face)
		if !k.machineBar() {
			avBox = avBox.Radius(k.FaceR(face / 2)).Background(k.Paper)
		}
		if k.squareChrome() && !k.machineBar() {
			avBox = avBox.Border(1, k.Rule)
		} else if !k.machineBar() {
			avBox = avBox.Shadow(0, 2+lift*14, 8+lift*22, -lift*4, k.shadow(k.Shadow))
		}
		av := At(avBox.Opacity(back).Children(func() {
			s.avatarLive(c, FaceOf(a.ID, a.Harness, inked, a.Orch, weightFor(face)), face, inked, s.p6FaceNow())
			s.faceMarks(c, k, a.ID, status, face, weightFor(face))
		}), cx-float64(face)/2, cy-float64(face)/2).Key("av-" + a.ID).Label(a.Name + ", " + word).OnClick(func() {
			// The release of a drag is not a press on the face (use-zoom-motion.ts · swallow).
			// With GIVE TO… on, the face tapped takes the role instead (role_rail.go).
			if !s.crewClickIsDrag(a.ID) && !s.roleFaceClick(a.ID, a.Name) {
				if s.slipsOn() {
					s.slipFacePress(a.ID) // it comes up as an open slip; a second press, its full view
				} else {
					s.focusAgent(a.ID)
				}
			}
		})
		if inRow {
			s.crewFace(av, a.ID, crew.At, K)
		}
		if s.crewDropOn() == a.ID {
			// The face a drop would swap with: the seal's ring round it.
			av.Border(L2(K, 3), k.Seal)
		}
		// Where it stands, for a role's drop; the gold ring round the face a role would go to.
		s.roleFaceAt(a.ID, a.Name, cx, cy, face)
		// Words, pictures or files dragged in from another app: the same gold ring, the box opens on it (prompt_give.go).
		if s.roleDropOn() == a.ID || s.agentTakesDrops(av, a.ID, a.Name) {
			av.Border(L2(K, 3), k.Gold)
		}
		s.cardMenuPress(av, a.ID)
		if inRow && av.Hovered() {
			hovered = a.ID
		}
		if status == "waiting" {
			d := K.L(12 * per)
			At(ui.Box(c).Size(d, d).Radius(k.FaceR(d/2)).Background(k.Wait).Shadow(0, 0, 0, 3, k.shadow(k.Paper)).Opacity(back),
				cx+22*K.S*per-float64(d)/2, cy-22*K.S*per-float64(d)/2)
		}
		// Its things, as coins round its shoulder: only once it stands in its row.
		if inRow {
			for i := range a.Attachments {
				if i >= 4 {
					break
				}
				t := a.Attachments[len(a.Attachments)-1-i] // the newest nearest the top
				ang := (-28 + 32*float64(i)) * math.Pi / 180
				coin := K.L(22)
				x, y := cx+50*K.S*math.Cos(ang), cy+50*K.S*math.Sin(ang)
				At(s.coin(c, k, t, coin).Opacity(back), x-float64(coin)/2, y-float64(coin)/2)
			}
		}
		// Its name under the face, on a patch of paper.
		// A click on the name opens, as the face does; a double-click renames it in place (name_edit.go).
		// Its field or refusal over the neighbours, and over an open card's outside press (name-edit.css · z-index 44).
		nameRow := ui.Row(c).Width(K.L(200)).Justify(ui.Center).Opacity(back)
		if s.nameOpen(a.ID, nameAtCrew) {
			nameRow.ZIndex(41)
		}
		At(nameRow.Children(func() {
			s.nameHostWith(c, k, nameAtCrew, a.ID, a.Name, nameLook{k.face(), nameSize, 500, k.Ink, nameW}, func() { s.focusAgent(a.ID) }, func(shown string) ui.Element {
				// Cut before its neighbour (scene-words.ts · nameMax): nameW was measured for it and
				// never applied, so at four columns long names ran into each other (owner 12-09, S24).
				return ui.Text(c, shown).Font(k.face()).FontSize(nameSize).FontWeight(500).LineHeight(1.2).TextColor(k.Ink).
					Background(k.Paper).Radius(k.R(3)).Shadow(0, 0, 0, 3, k.shadow(k.Paper)).SingleLine().MaxWidth(nameW)
			})
		}), cx-100*K.S, cy+42*K.S)
		// The role it holds, under its name: solid since it started, dashed for this session (role_rail.go).
		s.roleBadge(c, k, a.ID, cx, cy+42*K.S+float64(nameSize)*1.5, K, back)
	}
	s.crewHover(c, hovered)
	// An open card: a press anywhere else only closes it (ShelfCard.tsx · useOutsidePress).
	for _, a := range ws.Agents {
		if a.ID != s.card {
			continue
		}
		p := crew.At[a.ID]
		per := 1.0
		if f := s.m15FaceOf(a.ID, K); f != nil {
			p, per = zoom.Pos{X: f.X, Y: f.Y}, f.S
		}
		face := 64 * K.S * per
		ui.Box(c).Absolute().Left(0).Top(0).Size(float32(w), float32(h)).ZIndex(40).Key("card-outside").
			OnClick(func() { s.card = "" })
		s.agentCard(c, k, a, rect{K.X(p.X) - face/2, K.Y(p.Y) - face/2, face, face}, w, h)
	}
}

// coin is an attached thing on an agent's shoulder: a note's page, or a
// browser's initial on its tint (shared/item-look.ts · tintOf).
func (s *Store) coin(c *ui.Context, k Ink, t FleetAttachment, d float32) ui.Element {
	if t.Kind == "note" {
		note := ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Card)
		if k.squareChrome() {
			note = note.Border(1, k.Rule)
		} else {
			note = note.Shadow(0, 1, 3, 0, k.shadow(k.Shadow))
		}
		return note.AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			k.Glyph(c, "note", k.Ink, d*0.5)
		})
	}
	initial := strings.ToUpper(string([]rune(t.Title + " ")[0]))
	return ui.Box(c).Size(d, d).Radius(k.FaceR(d/2)).Background(k.tintFill(t.ID)).Border(1.5, k.Paper).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, initial).Font(k.mono()).FontSize(d * 0.42).FontWeight(700).TextColor(k.onTint(t.ID))
	})
}

// tints are shared/item-look.ts · TINTS; tintOf picks one by the thing's id,
// so a thing keeps its colour wherever it is drawn.
var tints = []ui.Color{ui.Hex("#6f8a5c"), ui.Hex("#5d6b7a"), ui.Hex("#7d6a9a"), ui.Hex("#4f7f7a"), ui.Hex("#a8692b"), ui.Hex("#7a5c8a"), ui.Hex("#8a6a4f")}

func tintOf(id string) ui.Color {
	var h uint32
	for _, u := range utf16.Encode([]rune(id)) {
		h = h*31 + uint32(u)
	}
	return tints[h%uint32(len(tints))]
}

// deskThumbs is zoom-camera.ts · deskThumbs at pan 0: four rows at most are
// fitted, and a taller grid scrolls under them (panMax > 0).
func deskThumbs(T zoom.Thumbs, w, h float64) (cam, float64) {
	viewH := 520 + 3*T.RowH
	b := T.Box
	S := zoom.FitScale(zoom.Box{W: b.W, H: min(b.H, viewH), CY: b.CY}, w, h)
	panMax := 0.0
	if b.H > viewH {
		panMax = max(0, 16+b.H*S-(h-deskBar))
	}
	if panMax == 0 {
		return cam{S, w / 2, h/2 - b.CY*S}, 0
	}
	return cam{S, w / 2, 16 - (b.CY-b.H/2)*S}, panMax
}

// stopArtifacts is the thumbs (items, v = 0): the shelf of faces over the
// workspace's browsers and notes, the most shared first. A grid taller than
// four rows scrolls, and only the rows in sight are built: the owner's
// workspace holds 300 (zoom-model.ts), and a frame should not pay for them.
func (s *Store) stopArtifacts(c *ui.Context, k Ink, w, h float64) {
	ws := s.openWorkspace()
	if ws == nil {
		return
	}
	items, things := itemsOf(ws, s.canvasOrder(ws))
	// A phone (zoom-camera.ts · phoneThumbs): the grid fills the screen's width.
	narrow := p6Narrow(w)
	s.p6.narrowStage = narrow
	th := zoom.ThumbsOf(items, agentsOf(ws), narrow)
	rest, restPan := deskThumbs(th, w, h)
	if narrow {
		pc := zoom.P6PhoneThumbs(th.Box, w, h, 0)
		rest, restPan = cam{pc.S, pc.Ox, pc.Oy}, pc.PanMax
	}
	K, panMax := s.m15ThumbsCam(rest, restPan)
	draw := func(top, bottom float64) {
		if panMax > 0 {
			// The ground under a scrolling grid is the screenful (zoom-frame.ts · tb).
			ground(c, k, K, zoom.Box{W: th.Box.W, H: (h + panMax) / K.S, CY: (h/2 + panMax/2 - K.Oy) / K.S}, 0.6)
		} else {
			ground(c, k, K, th.Box, 0.6)
		}
		s.artifactsAt(c, k, ws, th, things, K, top, bottom)
	}
	if panMax == 0 {
		draw(-1e9, 1e9)
		return
	}
	y := float64(s.thumbScroll.Y)
	ui.Scroll(c).Absolute().Left(0).Top(0).Size(float32(w), float32(h)).TrackScroll(&s.thumbScroll).Children(func() {
		ui.Box(c).Size(float32(w), float32(h+panMax)).Children(func() { draw(y-K.S*th.RowH, y+h+K.S*th.RowH) })
	})
}

// artifactsAt draws the head, the shelf and the cards whose row is between top and bottom (stage px).
func (s *Store) artifactsAt(c *ui.Context, k Ink, ws *FleetWorkspace, th zoom.Thumbs, things map[string]thing, K cam, top, bottom float64) {
	// Under a card its title and lines: at the camera's scale on a desk, pinned
	// on a phone at control (11) and caption (10) (scene-words.ts · SCENE_TYPE).
	ttlSize, capSize := K.L(13.6), K.L(10.45)
	if s.p6.narrowStage {
		ttlSize, capSize = 11, 10
	}
	if s.p6.narrowStage {
		// A phone's label in the marks' form, at (−150, −240) of the scene (zoom-frame.ts · paint).
		At(s.p6PhoneLabel(c, k, ws), K.X(-150), K.Y(-240))
	} else {
		At(s.seatHead(c, k, ws), K.X(-th.Box.W/2+50), K.Y(-240))
	}

	// The shelf: every agent, those carrying something first.
	row := zoom.ShelfRowOf(th.Shelf, 0, 1/K.S)
	byID := map[string]FleetAgent{}
	for _, a := range ws.Agents {
		byID[a.ID] = a
	}
	for _, id := range th.Shelf.Order {
		if row.O[id] <= 0 {
			continue
		}
		a := byID[id]
		At(s.inkFace(c, FaceOf(a.ID, a.Harness, s.statusOf(a), a.Orch, weightFor(36)), 36, s.statusOf(a)).Opacity(f32(row.O[id])), K.X(row.X[id])-18, K.Y(th.Shelf.Y)-18)
	}
	At(ui.Text(c, fmt.Sprint(len(ws.Agents))).Font(k.face()).FontSize(11).FontWeight(600).TextColor(k.OnSeal).
		Size(18, 18).TextAlign(ui.Center).LineHeight(1.6).Radius(k.R(2)).Background(k.SealFill), K.X(row.Seal), K.Y(th.Shelf.Y)-9)

	for _, id := range th.Order {
		t := things[id]
		p := th.At[id]
		cw, ch := K.L(168), K.L(108)
		x, y := K.X(p.X)-float64(cw)/2, K.Y(p.Y)-float64(ch)/2
		if y+float64(ch)+K.S*60 < top || y > bottom {
			continue // out of sight: not built
		}
		At(s.thumb(c, k, t, K, byID), x, y).Key("thumb-" + id).Label(t.Kind + ": " + t.Title).OnClick(func() { s.openItem(id) })
		owner := ""
		for _, o := range t.owners {
			owner = byID[o].Name
		}
		kind := "note"
		if t.Kind == "browser" {
			kind = t.Title
			if t.Host != nil && *t.Host != "" {
				kind = *t.Host
			}
		}
		captionY := y + float64(ch) + K.S*6
		// The pin beside the caption: at the camera's scale on a desk; on a phone a
		// thumb's target (pinTapMin square), from the thumb's foot so it never takes
		// the thumb's own press, the caption narrowing by it.
		pinW, pinY := K.L(pinSize), captionY
		if s.p6.narrowStage {
			pinW, pinY = pinTapMin, y+float64(ch)
		}
		At(ui.Column(c).Width(cw-pinW-K.L(6)).Children(func() {
			ui.Text(c, t.Title).Font(k.face()).FontSize(ttlSize).FontWeight(600).LineHeight(1.19).TextColor(k.Ink).SingleLine().Margin(0, 0, K.L(2), 0)
			ui.Text(c, kind).Font(k.mono()).FontSize(capSize).LineHeight(1.24).TextColor(k.InkSoft).SingleLine().Margin(0, 0, K.L(2), 0)
			if owner != "" {
				ui.Text(c, owner).Font(k.mono()).FontSize(capSize).LineHeight(1.24).TextColor(k.Ink).SingleLine()
			}
		}), x, captionY)
		pin := s.pinButton(c, k, "stop-pin-"+id, id, t.Title)
		if s.p6.narrowStage {
			pin.Size(pinTapMin, pinTapMin)
		} else {
			pin.TransformOrigin(0, 0).Scale(float32(K.S), float32(K.S))
		}
		At(pin, x+float64(cw-pinW), pinY)
	}
}

type thing struct {
	FleetAttachment
	owners []string
}

// itemsOf is a workspace's browsers and notes with who holds each, in the
// thumbs' order (zoom-model.ts): the carried first, newest first within each.
// canvas is the workspace's cards in the canvas's order when it is in memory.
func itemsOf(ws *FleetWorkspace, canvas []string) ([]zoom.Item, map[string]thing) {
	things := map[string]thing{}
	var order []string
	add := func(t FleetAttachment, owner string) {
		got, ok := things[t.ID]
		if !ok {
			got = thing{FleetAttachment: t}
			order = append(order, t.ID)
		}
		if owner != "" {
			got.owners = append(got.owners, owner)
		}
		things[t.ID] = got
	}
	for _, a := range ws.Agents {
		for _, t := range a.Attachments {
			add(t, a.ID)
		}
	}
	for _, t := range ws.Loose {
		add(t, "")
	}
	if len(canvas) > 0 {
		// The canvas's order when it is known; things it lacks keep the feed's.
		at := map[string]int{}
		for i, id := range canvas {
			at[id] = i
		}
		sort.SliceStable(order, func(i, j int) bool {
			ai, aok := at[order[i]]
			aj, bok := at[order[j]]
			return aok && bok && ai < aj
		})
	}
	slices.Reverse(order)
	var carried, loose []string
	for _, id := range order {
		if len(things[id].owners) > 0 {
			carried = append(carried, id)
		} else {
			loose = append(loose, id)
		}
	}
	order = append(carried, loose...)
	items := make([]zoom.Item, len(order))
	for i, id := range order {
		items[i] = zoom.Item{ID: id, Owners: things[id].owners}
	}
	return items, things
}

// canvasOrder is the workspace's card ids in the canvas's order, when it is the one in memory.
func (s *Store) canvasOrder(ws *FleetWorkspace) []string {
	front := s.frontWorkspace()
	if s.Workspace == nil || front == nil || front.ID != ws.ID {
		return nil
	}
	ids := make([]string, len(s.Workspace.Nodes))
	for i, n := range s.Workspace.Nodes {
		ids[i] = n.ID
	}
	return ids
}

// thumb is a thing's card (zoom.css · .zv-th): a browser's frame, its bar
// with its initial on its tint, a page sketched in the tint; or a note's page
// with its corner turned. The holder's face sits on its corner.
func (s *Store) thumb(c *ui.Context, k Ink, t thing, K cam, byID map[string]FleetAgent) ui.Element {
	L := K.L
	w, h := L(168), L(108)
	return ui.Box(c).Size(w, h).Children(func() {
		if t.Kind == "note" {
			s.p1NoteThumb(c, k, t, L, w, h)
		} else {
			tint := k.tintFill(t.ID)
			frame := ui.Column(c).Size(w, h).Background(k.Paper).Radius(k.R(L(8)))
			if k.squareChrome() {
				frame = frame.Border(1, k.Rule)
			} else {
				frame = frame.Shadow(0, L(6), L(18), 0, k.shadow(k.Shadow))
			}
			frame.Clip().Children(func() {
				ui.Row(c).Height(L(20)).Padding(0, L(8)).Gap(L(5)).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
					ui.Text(c, strings.ToUpper(string([]rune(t.Title + " ")[0]))).Font(k.mono()).FontSize(L(7.3)).FontWeight(600).TextColor(k.onTint(t.ID)).
						Size(L(12), L(12)).TextAlign(ui.Center).LineHeight(1.65).Radius(k.R(L(6))).Background(tint)
					host := t.Title
					if t.Host != nil && *t.Host != "" {
						host = *t.Host
					}
					ui.Text(c, host).Font(k.mono()).FontSize(L(9.9)).TextColor(k.InkSoft).SingleLine()
				})
				ui.Column(c).Padding(L(9), L(10)).Children(func() {
					ui.Box(c).Height(L(24)).FillWidth().Radius(k.R(L(2))).Background(tint).Opacity(0.85)
					ui.Box(c).Height(L(5)).FillWidth().Radius(k.R(L(2))).Background(k.Hair2).Margin(L(7), 0, 0, 0)
					ui.Box(c).Height(L(5)).WidthPercent(70).Radius(k.R(L(2))).Background(k.Hair2).Margin(L(7), 0, 0, 0)
				})
			})
		}
		if len(t.owners) > 0 {
			a := byID[t.owners[0]]
			d := L(26)
			ui.Box(c).Absolute().Left(w-L(29)).Top(h-L(21)).Size(d, d).Radius(k.FaceR(d/2)).Background(k.Paper).
				Shadow(0, 0, 0, L(2), k.shadow(k.Paper)).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
				Avatar(c, FaceOf(a.ID, a.Harness, "idle", a.Orch, weightFor(d)), d)
			})
		}
	})
}

// counts is a workspace's browsers and notes, each its glyph and its number.
func counts(c *ui.Context, k Ink, n FleetCounts, size float32) {
	countsSpaced(c, k, n, size, 6, 2, 0, false)
}

// countsSpaced is page-parts.tsx · Counts in its container's spacing: apart
// between the two, in between a glyph and its number, track the letter
// spacing; drop leaves a zero count out, as Counts does (the older callers
// still draw both).
func countsSpaced(c *ui.Context, k Ink, n FleetCounts, size, apart, in, track float32, drop bool) ui.Element {
	return ui.Row(c).Gap(apart).AlignItems(ui.Center).Children(func() {
		for _, part := range []struct {
			icon string
			n    int
		}{{"browsers", n.Browsers}, {"notes", n.Notes}} {
			if drop && part.n == 0 {
				steadyGap(c)
				continue
			}
			ui.Row(c).Gap(in).AlignItems(ui.Center).Children(func() {
				// page-parts.tsx · PAGE_GLYPH and NOTE_GLYPH: 12 viewBox, 1.3 stroke
				// (the theme's own page and note icons are drawn smaller, and a rule short).
				icon := p4PageGlyph(k.InkSoft)
				if part.icon == "notes" {
					icon = p4NoteGlyph(k.InkSoft)
				}
				ui.Image(c, icon).Size(size, size)
				ui.Text(c, fmt.Sprint(part.n)).Font(k.mono()).FontSize(size).LetterSpacing(k.track(track)).TextColor(k.InkSoft).Translate(0, p4CntNumLift)
			})
		}
	})
}
