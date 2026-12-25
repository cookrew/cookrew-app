package app

import "github.com/egoist/mygo/ui"

// THE ONE WINDOW A CARD IS (owner 12-25: the artifact's window rebuilt whole, on the parent an
// agent's card has; 12-15: an artifact's full view and an agent's interact in one style).
//
// An agent's card and an artifact's card are one window. The window owns everything the two have
// in common, so neither can drift from the other:
//
//   - where the sheet stands in its stage: in from the edges, its foot over the pager (cardPlace);
//   - its frame: the POI monitor's, glass's, or the paper card's (full_card.go · fullCard);
//   - its head, on one geometry (fullGeo): a face, a name over one line, and ONE toolbar at its
//     right, [ the view's own actions │ the window's keys ] (head_bar.go · headBar);
//   - the hairline under the head, a band under it when the card has something to say there,
//     and the body under that.
//
// What a card holds is its kind's. The two kinds, an agent's (full.go · agentCard) and an
// artifact's (artifact_card.go · artifactCard), both carry a cardBase and fill a cardWindow;
// nothing else draws a card. So a card looks and answers the same whichever machine its store
// reads: this Mac's own agents, another machine's, a sandbox's.

// cardBase is what every kind of card carries: the store it reads and the frame it is drawn in.
type cardBase struct {
	s *Store
	c *ui.Context
	k Ink
}

// cardKind is a kind of card: what it puts in the window.
type cardKind interface {
	// window is the kind's parts for a sheet sw across and sh tall, its head on g.
	window(sw, sh float64, g fullGeo) cardWindow
}

// cardWindow is a card's window in one frame: its geometry, and the parts its kind fills in.
// Each part draws itself on the sheet, in the sheet's own points.
type cardWindow struct {
	key string  // the sheet's key
	g   fullGeo // where the head puts its parts
	// clip: the sheet cuts what it holds at its edge (a page); an agent's does not, its name's
	// field and its menus overhang it.
	clip bool
	// headBand is the POI monitor's band behind the head (skin_poi.go · poiHead).
	headBand float32
	// head draws the head's parts: what a drag on it does, the face, the toolbar, the name; nil
	// while the card has none (its artifact is in full screen, over the whole window).
	head func(look fullCardLook)
	// band draws what stands between the head and the body (a refusal) and answers its height;
	// nil for a card that never has one.
	band func(look fullCardLook) float64
	// body draws what the card holds, from top down to the sheet's foot.
	body func(look fullCardLook, top float64)
	// over is drawn last, over the whole sheet (a panel opened from the head); nil for none.
	over func(look fullCardLook)
}

// cardSheet draws a kind's window sw×sh at x, y of its stage: the frame, the head and its
// hairline, the band, the body, and what stands over them.
func (s *Store) cardSheet(c *ui.Context, k Ink, kind cardKind, g fullGeo, x, y, sw, sh float64) ui.Element {
	win := kind.window(sw, sh, g)
	sheet, look := s.fullCard(c, k, sw, sh)
	if win.clip {
		sheet = sheet.Clip()
	}
	placed := At(sheet.Children(func() {
		if look.poi {
			poiHead(c, k, float32(sw), win.headBand)
		}
		if win.head != nil {
			win.head(look)
		}
		// The head's hairline (full-views.css · .zv-fv-head's border-bottom); the monitor draws its own band.
		if !look.poi {
			At(ui.Box(c).Size(float32(sw), 1).Background(k.Hair).PassThrough(), 0, float64(win.g.rule))
		}
		top := float64(win.g.rule) + 1
		if win.band != nil {
			top += win.band(look)
		}
		win.body(look, top)
		if win.over != nil {
			win.over(look)
		}
	}), x, y).Key(win.key)
	if win.head != nil {
		// The notes at the window's top right stand under this head, never over its keys.
		s.markHead(placed.Bounds(), win.g.rule+1)
	}
	return placed
}

// cardPlace is where a card's sheet stands in a stage w×h: in from its sides and its top, its foot
// over the pager (and the box, where the stage has one under it). roof is the room over the sheet
// when something stands there (a phone sheet's grabber); 0 keeps the geometry's own.
type cardPlace struct {
	x, y, sw, sh float64
}

func cardPlaceIn(w, h float64, g fullGeo, foot, roof float64) cardPlace {
	top := g.inset
	if roof > 0 {
		top = roof
	}
	return cardPlace{x: g.inset, y: top, sw: w - 2*g.inset, sh: h - top - foot}
}

// cardGeoFor is the geometry a card stands on in a stage w wide: a phone's, a desk's, and a
// desk's in the Active column however narrow that is (full_active.go).
func (s *Store) cardGeoFor(w float64) fullGeo {
	if s.fullCol {
		return deskFullGeo
	}
	return fullGeoFor(w)
}

// cardWhoWidth is the room for the name and its line: from their x to the toolbar's left, a gap short.
func cardWhoWidth(g fullGeo, barX float64) float32 {
	return float32(max(0, barX-barGap-float64(g.whoX)))
}

// cardName is a card's name on the head, in the card's face at the geometry's size.
func cardName(c *ui.Context, look fullCardLook, g fullGeo, name string, w float32) ui.Element {
	return ui.Text(c, name).Font(look.faceFont).FontSize(g.title).FontWeight(600).LetterSpacing(g.title / 100).LineHeight(1.15).
		TextColor(look.titleInk).SingleLine().MaxWidth(w)
}

// cardLine is the line under a card's name: mono, in the muted ink, at the geometry's size.
func cardLine(c *ui.Context, k Ink, g fullGeo, line string, w float32) ui.Element {
	return ui.Text(c, line).Font(Mono).FontSize(g.state).LetterSpacing(g.state * 0.06).LineHeight(1.2).TextColor(k.Muted).SingleLine().MaxWidth(w)
}
