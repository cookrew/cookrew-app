package app

import "github.com/egoist/mygo/ui"

// A page's card has one head row, not two (owner, 2026-12-10): the card's head is the page's
// head. Under the name stands the open tab's address, which a press turns into the address
// field; the page under it starts at its tab strip (browser_layer.go · browserBody).

// itemBrowserCard is the card the head and page work on, a bare one while the canvas has none.
func itemBrowserCard(t thing, card *Card) Card {
	if card != nil {
		return *card
	}
	return Card{ID: t.ID, Kind: "browser", Name: t.Title}
}

// itemAddress is what the head's second line says: the open tab's address, without its scheme.
func itemAddress(t thing, card Card) string {
	if u := activeBrowserTab(card).URL; u != "" {
		return bareURL(u)
	}
	if t.Host != nil {
		return *t.Host
	}
	return t.Title
}

// itemBrowserWho is the head's name column for a page, on the card's geometry: its name over
// its address (a press edits it); editing, the field stands in the column's place. w is the
// room up to the toolbar.
func (s *Store) itemBrowserWho(c *ui.Context, k Ink, look fullCardLook, g fullGeo, t thing, card Card, w float32) {
	b := s.chromeFor(card)
	if b.editing {
		At(s.browserAddressField(c, k, card).Size(max(80, w), 26), float64(g.whoX), float64(g.rule-26)/2)
		return
	}
	// The name and the address only draw (hit_slop.go · slopFace): a finger on them is on the
	// plate, not on the head round it that drags the card.
	who := ui.Column(c).Gap(g.whoGap).MinWidth(0).Children(func() {
		slopFace(cardName(c, look, g, t.Title, w))
		slopFace(cardLine(c, k, g, itemAddress(t, card), w))
	}).Key("browser-idplate").Label("Address: " + activeBrowserTab(card).URL).Tooltip("Edit the address").
		OnClick(func() { s.browserEditAddress(card) })
	At(tapFeel(who, k.Ink, 0), float64(g.whoX), float64(g.whoY))
}
