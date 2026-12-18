package app

import (
	"math"
	"slices"

	"github.com/egoist/mygo/ui"
)

// The pinned artifacts' groups as the panel and its windows draw them
// (pinned_groups.go is the tree): each group a tab strip over its shown card;
// a tab dragged anywhere shows where it would land (a group's half, or all of
// it, tinted; a slot in a strip; a new window) and goes there when let go;
// the hairline between two groups drags to share their room; a window moves by
// its strip's empty part and sizes by its corner, and ⇲ docks it back.

const (
	// pdActW is one action at a strip's right (⤢, split, dock back).
	pdActW = 22.0
	// pdDragStart is how far a press moves before it is a drag, not a click.
	pdDragStart = 4.0
	// pdWinW, pdWinH is a window a tab is moved out into; pdWinMinW, pdWinMinH the smallest it sizes to.
	pdWinW, pdWinH       = 380.0, 300.0
	pdWinMinW, pdWinMinH = 240.0, 160.0
	// pdWinKeep is how much of a window stays on the stage, however far it is moved.
	pdWinKeep = 80.0
	// pdSashHit is a sash's press target across its hairline.
	pdSashHit = 6.0
	// railDesignMaxW is the widest a dragged panel goes (the stage still bounds it).
	railDesignMaxW = 1100.0
)

// pdTabDrag is a tab being dragged: the card, where the pointer is in the
// stage, how far it moved, and whether it moved far enough to be a drag.
type pdTabDrag struct {
	id      string
	x, y    float64
	moved   float64
	started bool
}

// pdHit is a group as the last frame laid it, in the stage's points.
type pdHit struct {
	float   int
	box     pdBox
	tabRoom float64
}

// pdRect is a window, or the panel (float -1), in the stage's points.
type pdRect struct {
	float      int
	x, y, w, h float64
}

// pdGeo is what the last frame drew: where a drag can land.
type pdGeo struct {
	panel   pdRect
	windows []pdRect
	groups  []pdHit
	phone   bool
	stageW  float64
	stageH  float64
}

// pdNow is the open workspace's groups this frame: as the owner left them
// (else each card its own group, in the order the panel kept), holding exactly
// the cards the panel shows; a phone's has no windows.
func (s *Store) pdNow(phone bool) pdLayout {
	ids := cardIDs(s.railCards())
	p := s.railPrefOf(s.railWorkspace())
	base := pdDefault(cardIDs(railOrdered(s.railCards(), p.Order)))
	if p.Layout != nil {
		base = *p.Layout
	}
	l := pdFit(base, ids)
	if phone {
		l = pdFlat(l)
	}
	return l
}

// pdKeep keeps l as the open workspace's groups; write false holds it until a drag ends.
func (s *Store) pdKeep(l pdLayout, write bool) {
	ws := s.railWorkspace()
	p := s.railPrefOf(ws)
	kept := l.clone()
	p.Layout = &kept
	p.Order = pdAllTabs(l)
	if write {
		s.setRailPref(ws, p)
		return
	}
	s.holdRailPref(ws, p)
}

// railPanelW fits the saved width and its groups into the stage. On the desktop
// chat page the panel gives way before it can cover the Bench or Active column.
func (s *Store) railPanelW(w float64) float64 {
	phone := p6Narrow(w)
	pw := 302.0 // the design's 25.6% of a 1180 view
	if pref := s.railPrefOf(s.railWorkspace()).Width; pref > 0 {
		pw = pref
	}
	pw = math.Max(pw, pdMinW(s.pdNow(phone).Root))
	return math.Min(pw, s.railPanelLimit(w))
}

func (s *Store) railPanelLimit(w float64) float64 {
	limit := w - 2*railDesignMargin
	if !p6Narrow(w) && s.chatPageOn() {
		limit -= s.agentsStageLeft(w) + chatSideMinW + chatActiveMinW
	}
	return limit
}

// pdPanelBody draws the panel's groups in its body: x, y is the body's top left in the
// stage, w×h its size; the body is drawn from 0, top in the panel.
func (s *Store) pdPanelBody(c *ui.Context, k Ink, l pdLayout, x, y float64, top, w, h float32, phone bool) {
	root := l.Root
	if !phone && s.chatPageOn() {
		root = pdStackToFit(root, float64(w))
	}
	groups, sashes := pdLay(root, 0, float64(top), float64(w), float64(h))
	for _, g := range groups {
		s.pdGroup(c, k, l, -1, g, x, y-float64(top))
	}
	for _, sh := range sashes {
		s.pdSashView(c, k, l, -1, sh, x, y-float64(top))
	}
	s.rail.pd.phone = phone
}

// pdWindows draws the windows moved out of the panel, over the stage w×h.
func (s *Store) pdWindows(c *ui.Context, k Ink, l pdLayout, w, h float64) {
	for i, f := range l.Floats {
		fx := math.Max(pdWinKeep-f.W, math.Min(w-pdWinKeep, f.X))
		fy := math.Max(0, math.Min(h-pdWinStripMin(), f.Y))
		fw, fh := math.Max(pdWinMinW, f.W), math.Max(pdWinMinH, f.H)
		s.rail.pd.windows = append(s.rail.pd.windows, pdRect{float: i, x: fx, y: fy, w: fw, h: fh})
		win := ui.Box(c.Key("pd-window-"+itoa(i))).Absolute().Left(float32(fx)).Top(float32(fy)).Size(float32(fw), float32(fh)).
			Background(withAlpha(k.Card, 0.96)).Border(1, k.Hair2).Radius(k.R(10)).
			Shadow(0, 18, 48, 0, k.shadow(k.Shadow)).ZIndex(52 + i).Clip().Label("Pinned window")
		win.Children(func() {
			groups, sashes := pdLay(f.Root, 0, 0, fw, fh)
			for _, g := range groups {
				s.pdGroup(c, k, l, i, g, fx, fy)
			}
			for _, sh := range sashes {
				s.pdSashView(c, k, l, i, sh, fx, fy)
			}
			s.pdWindowCorner(c, k, l, i, float32(fw), float32(fh))
		})
	}
}

// pdGroup draws group g of the panel (float -1) or of window float, its box in
// its container's points, the container's top left at ox, oy in the stage.
func (s *Store) pdGroup(c *ui.Context, k Ink, l pdLayout, float int, g pdBox, ox, oy float64) {
	_, things, _ := s.itemDeck()
	cards := make(map[string]*Card)
	for _, cd := range s.railCards() {
		cards[cd.ID] = cd
	}
	acts := 1
	if len(g.Node.Tabs) > 1 {
		acts++
	}
	if float >= 0 {
		acts++
	}
	room := g.W - float64(acts)*pdActW - 6
	s.rail.pd.groups = append(s.rail.pd.groups, pdHit{float: float, box: pdBox{Path: g.Path, X: ox + g.X, Y: oy + g.Y, W: g.W, H: g.H, Node: g.Node}, tabRoom: room})
	W, H := float32(g.W), float32(g.H)
	key := "pd-group-" + itoa(float) + "-" + pdPathKey(g.Path)
	At(ui.Box(c.Key(key)).Size(W, H).Clip().Children(func() {
		// The strip: the tabs, then its actions; a window's empty strip moves the window.
		ui.Box(c).Absolute().Left(0).Top(0).Size(W, pdTabH).Background(withAlpha(k.Paper2, 0.9)).
			BorderWidth(0, 0, 1, 0).BorderColor(k.Hair2)
		if float >= 0 {
			s.pdWindowGrip(c, l, float, W, room)
		}
		tw := pdTabW(len(g.Node.Tabs), room)
		for i, id := range g.Node.Tabs {
			t, ok := things[id]
			if !ok {
				name := id
				if cd := cards[id]; cd != nil {
					name = cd.Name
				}
				t = thing{FleetAttachment: FleetAttachment{ID: id, Title: name}}
			}
			s.pdTab(c, k, l, cards[id], t, id == g.Node.Active, float32(float64(i)*tw), float32(tw), ox+g.X+float64(i)*tw, oy+g.Y)
		}
		s.pdActions(c, k, l, float, g, W)
		// The shown card under the strip.
		active := cards[g.Node.Active]
		if active == nil {
			return
		}
		t, ok := things[active.ID]
		if !ok {
			t = thing{FleetAttachment: FleetAttachment{ID: active.ID, Kind: active.Kind, Title: active.Name}}
		}
		bodyH := H - pdTabH
		body := tapFeel(ui.Box(c.Key("pinned-cell-"+active.ID)).Absolute().Left(0).Top(pdTabH).Size(W, bodyH).Background(k.Paper).Clip().
			Focusable().Label("Open "+t.Title).OnClick(func() { s.openItem(active.ID) }), k.Ink, 0)
		body.Children(func() {
			s.railDesignFill(c, k, active, t, active.ID == s.pdFront(l), W, bodyH)
		})
		// The group's hairline edges part it from its neighbours.
		ui.Box(c).Absolute().Right(0).Top(0).Size(1, H).Background(k.Hair2).PassThrough()
		ui.Box(c).Absolute().Left(0).Bottom(0).Size(W, 1).Background(k.Hair2).PassThrough()
	}), g.X, g.Y)
}

func pdPathKey(path []int) string {
	out := "r"
	for _, p := range path {
		out += "." + itoa(p)
	}
	return out
}

// pdFront is the browser that holds the app's one cast: of the cards shown (each
// group's shown tab), the one tapped live, else the first.
func (s *Store) pdFront(l pdLayout) string {
	shown := make(map[string]bool)
	var mark func(n pdNode)
	mark = func(n pdNode) {
		if n.group() {
			shown[n.Active] = true
			return
		}
		for _, k := range n.Kids {
			mark(k)
		}
	}
	mark(l.Root)
	for _, f := range l.Floats {
		mark(f.Root)
	}
	var cards []*Card
	for _, cd := range s.railCards() {
		if shown[cd.ID] {
			cards = append(cards, cd)
		}
	}
	return railFrontID(cards, s.deep.arts.railFront)
}

// pdTab is one tab at x in its strip, tw wide (sx, sy its top left in the stage): its
// glyph and name, the seal along its top while shown; a press shows it, a drag moves it.
// Its × unpins it.
func (s *Store) pdTab(c *ui.Context, k Ink, l pdLayout, card *Card, t thing, on bool, x, tw float32, sx, sy float64) {
	id := t.ID
	tab := ui.Box(c.Key("pd-tab-"+id)).Absolute().Left(x).Top(0).Size(tw, pdTabH).Focusable().
		Label(t.Title).Tooltip(t.Title + " — drag to a side to split, out of the panel to float").Cursor(ui.CursorPointer)
	dragging := s.rail.tab != nil && s.rail.tab.id == id && s.rail.tab.started
	if on {
		tab.Background(k.Card)
	}
	if dragging {
		tab.Opacity(0.45)
	}
	px, py, _ := tab.PointerPosition()
	at := func() (float64, float64) { return sx + float64(px), sy + float64(py) }
	dx, dy, held := tab.Dragged()
	_, _, ended := tab.DragEnded()
	d := s.rail.tab
	mine := d != nil && d.id == id
	switch {
	case held:
		ax, ay := at()
		next := pdTabDrag{id: id}
		if mine {
			next = *d
		}
		next.x, next.y = ax, ay
		next.moved += math.Abs(float64(dx)) + math.Abs(float64(dy))
		next.started = next.started || next.moved >= pdDragStart
		s.rail.tab = &next
	case ended && mine:
		s.rail.tab = nil
		if d.started {
			ax, ay := at()
			s.pdDrop(l, id, ax, ay)
			s.rail.tabDropped = id
		}
	case mine:
		s.rail.tab = nil // a click, or a press the system took back
	}
	tab.OnClick(func() {
		if s.rail.tabDropped == id { // the press that moved it is no click
			s.rail.tabDropped = ""
			return
		}
		s.pdKeep(pdActivate(l, id), true)
	})
	col := k.InkSoft
	if on {
		col = k.Ink
	}
	tab.Children(func() {
		if on {
			ui.Box(c).Absolute().Left(0).Top(0).Size(tw, 2).Background(k.Seal).PassThrough()
		}
		ui.Row(c).Absolute().Left(0).Top(0).Size(tw, pdTabH).Padding(0, 20, 0, 8).Gap(5).AlignItems(ui.Center).PassThrough().Children(func() {
			kind := t.Kind
			if kind == "" && card != nil {
				kind = card.Kind
			}
			k.CrGlyph(c, kind, col, 11)
			ui.Text(c, t.Title).Font(Mono).FontSize(10).LineHeight(1).TextColor(col).SingleLine().Shrink(1).MinWidth(0)
		})
	})
	// Its × beside it, not in it: a press on it is the ×'s, never the tab's drag.
	if card != nil && card.Pinned && (on || tab.Hovered()) {
		tapFeel(ui.Box(c.Key("pd-tab-x-"+id)).Absolute().Left(x+tw-19).Top(5).Size(16, 16).Radius(k.R(4)).AlignItems(ui.Center).Justify(ui.Center).
			Focusable().Label("Unpin "+t.Title).Tooltip("Unpin it").OnClick(func() { s.setPinned(id, false) }), k.Ink, k.R(4)).Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(12).LineHeight(1).TextColor(k.Muted).PassThrough()
		})
	}
}

// pdActions is the strip's right: ⤢ opens the shown card in full; ⫿ moves it into
// a group of its own beside (with more than one tab); a window's ⇲ docks it back.
func (s *Store) pdActions(c *ui.Context, k Ink, l pdLayout, float int, g pdBox, w float32) {
	active := g.Node.Active
	act := func(key, glyph, label string, i int, fn func()) {
		tapFeel(ui.Box(c.Key(key)).Absolute().Left(w-float32(i+1)*pdActW-3).Top(2).Size(pdActW, pdTabH-4).Radius(k.R(4)).
			AlignItems(ui.Center).Justify(ui.Center).Focusable().Label(label).Tooltip(label).OnClick(fn), k.Ink, k.R(4)).Children(func() {
			ui.Text(c, glyph).Font(Mono).FontSize(12).LineHeight(1).TextColor(k.InkSoft).PassThrough()
		})
	}
	i := 0
	act("pd-full-"+active, "⤢", "Open it in full", i, func() { s.openItem(active) })
	i++
	if len(g.Node.Tabs) > 1 {
		act("pd-split-"+active, "◫", "Split it to the right", i, func() {
			s.pdKeep(pdMove(l, active, pdTarget{Float: float, Path: g.Path, Zone: pdRight}, 0, 0), true)
		})
		i++
	}
	if float >= 0 && pdFirstGroup(g.Path) {
		act("pd-dock-"+itoa(float)+"-"+pdPathKey(g.Path), "⇲", "Dock the window back into the panel", i, func() {
			s.pdKeep(pdDockBack(l, float), true)
		})
	}
}

// pdFirstGroup is whether path is a window's first group (where its ⇲ stands).
func pdFirstGroup(path []int) bool {
	for _, p := range path {
		if p != 0 {
			return false
		}
	}
	return true
}

// pdWindowGrip is a window's strip beyond its tabs: dragged, it moves the window.
func (s *Store) pdWindowGrip(c *ui.Context, l pdLayout, float int, w float32, room float64) {
	tabs := 0.0
	if float < len(l.Floats) {
		if g := l.Floats[float].Root; g.group() {
			tabs = pdTabW(len(g.Tabs), room) * float64(len(g.Tabs))
		} else {
			return // a split window moves by its first group's strip only
		}
	}
	grip := ui.Box(c.Key("pd-window-grip-"+itoa(float))).Absolute().Left(float32(tabs)).Top(0).Size(max(0, w-float32(tabs)), pdTabH).
		Cursor(ui.CursorMove).Label("Move the window")
	dx, dy, held := grip.Dragged()
	if s.pdHandle("pd-window-grip-"+itoa(float), held) && (dx != 0 || dy != 0) && float < len(l.Floats) {
		next := l.clone()
		next.Floats[float].X += float64(dx)
		next.Floats[float].Y += float64(dy)
		s.pdKeep(next, false)
	}
}

// pdWindowCorner is a window's bottom right: dragged, it sizes the window.
func (s *Store) pdWindowCorner(c *ui.Context, k Ink, l pdLayout, float int, w, h float32) {
	corner := ui.Box(c.Key("pd-window-size-"+itoa(float))).Absolute().Left(w-14).Top(h-14).Size(14, 14).
		Cursor(ui.CursorResizeNWSE).Label("Size the window").ZIndex(3)
	corner.Draw(func(p *ui.Painter, r ui.Rect) {
		for i := float32(0); i < 3; i++ {
			p.StrokePath(new(ui.Path).MoveTo(r.X+r.W-3-i*4, r.Y+r.H-2).LineTo(r.X+r.W-2, r.Y+r.H-3-i*4), 1, k.Muted)
		}
	})
	dx, dy, held := corner.Dragged()
	if s.pdHandle("pd-window-size-"+itoa(float), held) && (dx != 0 || dy != 0) && float < len(l.Floats) {
		next := l.clone()
		f := &next.Floats[float]
		f.W, f.H = math.Max(pdWinMinW, f.W+float64(dx)), math.Max(pdWinMinH, f.H+float64(dy))
		s.pdKeep(next, false)
	}
}

// pdSashView is the hairline between two groups: dragged, it shares their room.
func (s *Store) pdSashView(c *ui.Context, k Ink, l pdLayout, float int, sh pdSash, ox, oy float64) {
	row := sh.Dir == pdRow
	x, y, w, h := sh.X-pdSashHit/2, sh.Y, pdSashHit, sh.H
	cursor := ui.CursorResizeColumn
	if !row {
		x, y, w, h = sh.X, sh.Y-pdSashHit/2, sh.W, pdSashHit
		cursor = ui.CursorResizeRow
	}
	key := "pd-sash-" + itoa(float) + "-" + pdPathKey(sh.Path) + "-" + itoa(sh.I)
	sash := ui.Box(c.Key(key)).Absolute().Left(float32(x)).Top(float32(y)).Size(float32(w), float32(h)).Cursor(cursor).ZIndex(4).
		Role(ui.RoleSeparator).Label("Resize the groups")
	px, py, _ := sash.PointerPosition()
	_, _, held := sash.Dragged()
	if s.pdHandle(key, held) {
		at := x + float64(px) - sh.From
		if !row {
			at = y + float64(py) - sh.From
		}
		least := pdGroupMinH / max(1, sh.Room)
		if row {
			least = (pdGroupMinW * 0.6) / max(1, sh.Room)
		}
		s.pdKeep(pdResize(l, float, sh.Path, sh.I, at/max(1, sh.Room), min(0.45, least)), false)
	}
	if held || sash.Hovered() {
		sash.Draw(func(p *ui.Painter, r ui.Rect) {
			if row {
				p.Fill(ui.Rect{X: r.X + r.W/2 - 1, Y: r.Y, W: 2, H: r.H}, k.Seal, 0)
				return
			}
			p.Fill(ui.Rect{X: r.X, Y: r.Y + r.H/2 - 1, W: r.W, H: 2}, k.Seal, 0)
		})
	}
}

// pdTargetAt is where a tab let go at x, y in the stage lands: a window's group (the
// top window first), the panel's, or — off both, on a desk — a new window there.
func (g pdGeo) pdTargetAt(x, y float64) (pdTarget, pdHit, bool) {
	inside := func(r pdRect) bool { return x >= r.x && x < r.x+r.w && y >= r.y && y < r.y+r.h }
	hitIn := func(float int) (pdTarget, pdHit, bool) {
		for _, h := range g.groups {
			b := h.box
			if h.float == float && x >= b.X && x < b.X+b.W && y >= b.Y && y < b.Y+b.H {
				zone, index := pdZoneAt(b, x, y, h.tabRoom)
				return pdTarget{Float: float, Path: slices.Clone(b.Path), Zone: zone, Index: index}, h, true
			}
		}
		return pdTarget{}, pdHit{}, false
	}
	for i := len(g.windows) - 1; i >= 0; i-- {
		if inside(g.windows[i]) {
			return hitIn(g.windows[i].float)
		}
	}
	if inside(g.panel) {
		return hitIn(-1)
	}
	if g.phone {
		return pdTarget{}, pdHit{}, false
	}
	return pdTarget{New: true, X: math.Max(0, x-60), Y: math.Max(0, y-pdTabH/2)}, pdHit{}, true
}

// pdDrop moves tab id to where it was let go, and keeps the layout.
func (s *Store) pdDrop(l pdLayout, id string, x, y float64) {
	t, _, ok := s.rail.pdLast.pdTargetAt(x, y)
	if !ok {
		return
	}
	s.pdKeep(pdMove(l, id, t, pdWinW, pdWinH), true)
}

// pdDropPreview is the dragged tab's ghost at the pointer and where it would land.
func (s *Store) pdDropPreview(c *ui.Context, k Ink) {
	d := s.rail.tab
	if d == nil || !d.started {
		return
	}
	t, hit, ok := s.rail.pd.pdTargetAt(d.x, d.y)
	if ok {
		var x, y, w, h float64
		switch {
		case t.New:
			x, y, w, h = t.X, t.Y, pdWinW, pdWinH
		case t.Zone == pdStrip:
			tw := pdTabW(len(hit.box.Node.Tabs)+1, hit.tabRoom)
			x, y, w, h = hit.box.X+float64(t.Index)*tw-1, hit.box.Y+3, 3, pdTabH-6
		default:
			b := hit.box
			b.Y, b.H = b.Y+pdTabH, b.H-pdTabH
			x, y, w, h = pdZoneRect(b, t.Zone)
		}
		mark := ui.Box(c.Key("pd-drop")).Absolute().Left(float32(x)).Top(float32(y)).Size(float32(w), float32(h)).
			Background(k.Seal.Alpha(0.16)).Border(1.5, k.Seal).Radius(k.R(6)).ZIndex(90).PassThrough().HitTest(p6NoHit)
		if t.New {
			mark.Children(func() {
				ui.Text(c, "Float it here").Font(Mono).FontSize(10).TextColor(k.Seal).Absolute().Left(10).Top(8)
			})
		}
	}
	_, things, _ := s.itemDeck()
	title := d.id
	if th, ok := things[d.id]; ok {
		title = th.Title
	}
	ui.Row(c.Key("pd-ghost")).Absolute().Left(float32(d.x+10)).Top(float32(d.y+8)).Height(pdTabH).Padding(0, 10).AlignItems(ui.Center).
		Background(k.Card).Border(1, k.Seal).Radius(k.R(6)).Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).ZIndex(91).PassThrough().HitTest(p6NoHit).
		Children(func() {
			ui.Text(c, title).Font(Mono).FontSize(10).TextColor(k.Ink).SingleLine()
		})
}

// pdHolding is whether a drag in the groups is under way: web views show their pictures
// meanwhile, so the pointer stays the app's over them.
func (s *Store) pdHolding() bool {
	return s.rail.tab != nil && s.rail.tab.started || s.rail.handle != ""
}

// pdHandle is whether the handle key is held this frame: the first held takes the hand,
// and as it lets go the layout it moved is written once.
func (s *Store) pdHandle(key string, held bool) bool {
	switch {
	case held && (s.rail.handle == "" || s.rail.handle == key):
		s.rail.handle = key
		return true
	case !held && s.rail.handle == key:
		s.rail.handle = ""
		s.saveShellPrefs()
	}
	return false
}

// pdWinStripMin is how much of a window's top stays above the stage's foot.
func pdWinStripMin() float64 { return pdTabH + 10 }
