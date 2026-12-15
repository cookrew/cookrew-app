package app

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE ARTIFACT CARD, ANYWHERE (owner, 2026-12-04; docs/media-cards-2026-12-04.html P2/P3): a thumb pulled
// out of an agent's artifacts column, or a picture's video or PDF tapped in its transcript, floats over the
// transcript as a card of its own: a 28px head (the item's glyph and name; ⤢ opens it in full, × puts it
// back), the live item under it as the attach panel draws it, a grip at the foot's right that resizes it.
// The head moves it; brought within 48px of the column it lights the column, and let go there it springs
// back in. Floats belong to the agent's full view: leaving it puts every one back in the column.

const (
	floatHeadH        = 28
	floatW, floatH    = 420, 300
	floatMinW         = 240
	floatMinH         = 160
	floatSnap         = 48
	floatPullFrom     = 8 // how far a thumb moves before it is a float, not a click
	floatDockDuration = 260 * time.Millisecond
)

// artFloat is one artifact card floating over an agent's transcript, in the sheet's coordinates.
type artFloat struct {
	x, y, w, h float32
	// place: just pulled out of the column, it goes under the pointer in the layer's next build.
	place bool
	// docking: let go near the column, it springs into it from where it was.
	docking bool
}

// artGeo is where the transcript's body and the column stand on the sheet, as last built.
type artGeo struct{ bx, by, bw, bh, colX float32 }

// artDrag is the one press moving a float: a thumb pulled out of the column, a head, or a grip.
type artDrag struct {
	id, via string  // via: pull | head | grip
	dx, dy  float32 // a pull's move before it is a float
	// gx, gy: where on the float the pointer holds it (a grip: how far inside the float.s corner).
	gx, gy float32
}

type artFloats struct {
	agent string
	cards map[string]*artFloat
	order []string // drawn in this order, the last on top
	drag  artDrag
	hot   string // the float whose drop would dock it: the column is lit
	// pulled is the thumb a pull made a float of: its press's click is no click.
	pulled string
	geo    artGeo
	// px, py: the pointer on the sheet, as the layer last read it. A float follows it, not Dragged's
	// deltas, which are in the axes of an element that itself moves.
	px, py float32
}

// clear puts every float back in the column.
func (fl *artFloats) clear() {
	fl.cards, fl.order, fl.drag, fl.hot, fl.pulled = nil, nil, artDrag{}, "", ""
}

func (fl *artFloats) floating(id string) bool { return fl.cards[id] != nil }

func (fl *artFloats) remove(id string) {
	delete(fl.cards, id)
	for i, o := range fl.order {
		if o == id {
			fl.order = append(fl.order[:i:i], fl.order[i+1:]...)
			break
		}
	}
	if fl.hot == id {
		fl.hot = ""
	}
}

func (fl *artFloats) add(id string, f *artFloat) {
	if fl.cards == nil {
		fl.cards = map[string]*artFloat{}
	}
	fl.remove(id)
	fl.cards[id] = f
	fl.order = append(fl.order, id)
}

// clamp keeps f over the transcript's body, no larger than it.
func (fl *artFloats) clamp(f *artFloat) {
	g := fl.geo
	if g.bw <= 0 || g.bh <= 0 {
		return
	}
	f.w, f.h = min(max(f.w, floatMinW), g.bw), min(max(f.h, floatMinH), g.bh)
	f.x = max(g.bx, min(f.x, g.bx+g.bw-f.w))
	f.y = max(g.by, min(f.y, g.by+g.bh-f.h))
}

// near is whether f's right edge is within reach of the column.
func (fl *artFloats) near(f *artFloat) bool { return f.x+f.w >= fl.geo.colX-floatSnap }

// floatArt floats agent's artifact id over its transcript, in the middle of the body; false when the
// agent is not the one in full (the caller opens it in full instead).
func (s *Store) floatArt(agent, id string) bool {
	if agent == "" || s.full != agent || id == "" {
		return false
	}
	fl := &s.deep.arts.fl
	if fl.agent != agent {
		fl.clear()
		fl.agent = agent
	}
	if st := &s.deep.arts; st.open == id {
		st.open, st.openFor = "", "" // one place shows it: the float
	}
	if f := fl.cards[id]; f != nil && !f.docking {
		fl.add(id, f) // on top
		return true
	}
	g := fl.geo
	n := float32(len(fl.order) % 5)
	f := &artFloat{x: g.bx + (g.bw-floatW)/2 + 24*n, y: g.by + 40 + 24*n, w: floatW, h: floatH}
	if g.bw <= 0 {
		f.x, f.y = 60, 120
	}
	fl.clamp(f)
	fl.add(id, f)
	return true
}

// artPull reads a column thumb's press: moved past floatPullFrom it is a float under the pointer, which the
// rest of the press moves; let go near the column it docks again.
func (s *Store) artPull(cell ui.Element, id string) {
	fl := &s.deep.arts.fl
	d := &fl.drag
	dx, dy, held := cell.Dragged()
	mine := d.id == id && d.via == "pull"
	switch {
	case held && (d.id == "" || mine):
		if d.id == "" {
			*d = artDrag{id: id, via: "pull"}
		}
		f := fl.cards[id]
		if f == nil {
			d.dx, d.dy = d.dx+dx, d.dy+dy
			if math.Hypot(float64(d.dx), float64(d.dy)) < floatPullFrom {
				return
			}
			if st := &s.deep.arts; st.open == id {
				st.open, st.openFor = "", ""
			}
			fl.add(id, &artFloat{w: floatW, h: floatH, place: true})
			fl.pulled = id
			d.gx, d.gy = floatW/2, floatHeadH/2
		}
	case mine && cell.PressCanceled():
		fl.remove(id)
		*d = artDrag{}
	case mine:
		s.artLetGo(id)
	}
}

// artLetGo ends the press moving id: near the column it docks, elsewhere it stays.
func (s *Store) artLetGo(id string) {
	fl := &s.deep.arts.fl
	fl.drag = artDrag{}
	if f := fl.cards[id]; f != nil && fl.hot == id {
		f.docking = true
	}
	fl.hot = ""
}

// artFloats draws agent a's floats over its sheet, after the column.
func (s *Store) artFloats(c *ui.Context, k Ink, a *FleetAgent) {
	fl := &s.deep.arts.fl
	if fl.agent != a.ID {
		fl.clear()
		fl.agent = a.ID
	}
	things := map[string]thing{}
	for _, t := range s.artsOf(a) {
		things[t.ID] = t
	}
	for _, id := range append([]string(nil), fl.order...) {
		if _, ok := things[id]; !ok {
			fl.remove(id)
		}
	}
	// The layer is the whole sheet, the pointer's place on it read for a float just pulled out.
	g := fl.geo
	layer := ui.Box(c.Key("art-floats")).Absolute().Left(0).Top(0).Size(g.colX+200, g.by+g.bh+8).PassThrough().HitTest(p6NoHit).ZIndex(20)
	fl.px, fl.py, _ = layer.PointerPosition()
	// The float a pull or a head holds follows the pointer.
	if d := fl.drag; d.id != "" && (d.via == "pull" || d.via == "head") {
		if f := fl.cards[d.id]; f != nil && !f.docking {
			f.x, f.y, f.place = fl.px-d.gx, fl.py-d.gy, false
			fl.clamp(f)
			fl.hot = map[bool]string{true: d.id}[fl.near(f)]
		}
	}
	layer.Children(func() {
		for _, id := range append([]string(nil), fl.order...) {
			if f := fl.cards[id]; f != nil {
				s.artFloat(c, k, a, things[id], f)
			}
		}
	})
}

// artFloat is one float: its head, the live item, its grip; docking, it springs into the column and goes.
func (s *Store) artFloat(c *ui.Context, k Ink, a *FleetAgent, t thing, f *artFloat) {
	fl := &s.deep.arts.fl
	id := t.ID
	card := ui.Column(c.Key("float-"+id)).Absolute().Left(f.x).Top(f.y).Size(f.w, f.h).Radius(k.R(10)).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 14, 36, 0, k.shadow(k.Shadow)).Clip().Label(t.Title + ", floating")
	target := float32(0)
	if f.docking {
		target = 1
	}
	p := card.AnimateTo("dock", target, ui.Animation{Spring: ui.SpringOptions{Duration: floatDockDuration}})
	if p > 0 {
		// Into the column's head: smaller, fading, its right edge going to the column's.
		scale := 1 - 0.6*p
		card.TransformOrigin(1, 0).Translate((fl.geo.colX+8+168-(f.x+f.w))*p, (fl.geo.by+40-f.y)*p).Scale(scale, scale).
			Opacity(1 - p).HitTest(p6NoHit)
		if f.docking && p >= 0.98 {
			fl.remove(id)
			c.AnimationFrame()
		}
	}
	card.Children(func() {
		s.artFloatHead(c, k, t, f)
		body := ui.Box(c).Size(f.w, f.h-floatHeadH).Clip()
		body.Children(func() {
			item := s.itemCard(id)
			if t.Kind == "note" {
				s.noteBody(c, k, t, item, f.w, f.h-floatHeadH)
				return
			}
			s.browserBody(c, k, t, item, f.w, f.h-floatHeadH)
		})
		// The grip at the foot's right resizes it: two short diagonals in the muted ink.
		grip := ui.Box(c.Key("float-grip-"+id)).Absolute().Right(0).Bottom(0).Size(16, 16).Label("Resize " + t.Title).
			Draw(func(pt *ui.Painter, r ui.Rect) {
				for _, o := range []float32{5, 9} {
					pt.StrokePath(new(ui.Path).MoveTo(r.X+r.W-3, r.Y+r.H-o).LineTo(r.X+r.W-o, r.Y+r.H-3), 1.2, k.Muted)
				}
			})
		_, _, held := grip.Dragged()
		switch d := &fl.drag; {
		case held && d.id == "":
			*d = artDrag{id: id, via: "grip", gx: f.x + f.w - fl.px, gy: f.y + f.h - fl.py}
		case held && d.id == id && d.via == "grip":
			f.w, f.h = fl.px+d.gx-f.x, fl.py+d.gy-f.y
			fl.clamp(f)
		case d.id == id && d.via == "grip":
			*d = artDrag{}
		}
	})
}

// artFloatHead is the float's head: what it is, ⤢, its pin and ×; a press on the rest of it moves the float.
func (s *Store) artFloatHead(c *ui.Context, k Ink, t thing, f *artFloat) {
	fl := &s.deep.arts.fl
	id := t.ID
	head := ui.Row(c.Key("float-head-"+id)).Size(f.w, floatHeadH).Shrink(0).Padding(0, 6, 0, 10).Gap(6).AlignItems(ui.Center).
		Background(k.Paper2).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Label("Move " + t.Title)
	_, _, held := head.Dragged()
	switch d := &fl.drag; {
	case held && d.id == "":
		*d = artDrag{id: id, via: "head", gx: fl.px - f.x, gy: fl.py - f.y}
		fl.add(id, f) // the one moved is on top
	case held && d.id == id && d.via == "head":
	case d.id == id && d.via == "head":
		if head.PressCanceled() {
			fl.drag, fl.hot = artDrag{}, ""
			break
		}
		s.artLetGo(id)
	}
	head.Children(func() {
		k.CrGlyph(c, t.Kind, k.InkSoft, 12)
		ui.Text(c, t.Title).Font(k.mono()).FontSize(11).LineHeight(1).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0).PassThrough()
		btn := func(word, label, tip string, do func()) {
			ui.Box(c).Size(22, 22).Radius(k.R(6)).AlignItems(ui.Center).Justify(ui.Center).Key("float-" + word + "-" + id).Label(label).Tooltip(tip).
				OnClick(do).Children(func() {
				ui.Text(c, word).Font(k.mono()).FontSize(13).LineHeight(1).TextColor(k.InkSoft).PassThrough()
			})
		}
		btn("⤢", "Open "+t.Title+" in full", "Open it in full", func() {
			fl.remove(id)
			s.openItem(id)
		})
		// Pinned into the Agents view's rail, or taken out of it (pin.go).
		s.pinButton(c, k, "float-pin-"+id, id, t.Title)
		btn("×", "Dock "+t.Title, "Put it back in the artifacts", func() { f.docking = true })
	})
}
