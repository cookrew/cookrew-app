package app

import "github.com/egoist/mygo/ui"

// A browser's item sheet has one head row, not two (owner, 2026-12-10): the
// sheet's head is the page's head. Under the name stands the open tab's
// address, which a press turns into the address field; New tab is a small
// round + right after it (and the tabs' pill, with more than one); Full screen
// is a round button beside the pin. The page under it starts at its tab strip
// (browserBodyIn, headed).

const (
	itemRoundBtn = 22.0 // New tab and Full screen: the pin's size, round
	itemAddrGap  = 6.0  // between the address and its +
	itemPillW    = 37.8 // the tabs' pill (browserTabsPill)
)

// itemBrowserCard is the card the head and page work on, a bare one while the canvas has none.
func itemBrowserCard(t thing, card *Card) Card {
	if card != nil {
		return *card
	}
	return Card{ID: t.ID, Kind: "browser", Name: t.Title}
}

// itemAddrExtra is what the + (and the pill) take after the address, from the name's room; plus:
// the + stands there (a phone's head; a desk's has it in the toolbar, head_bar.go · itemTools).
func itemAddrExtra(card Card, plus bool) float64 {
	extra := 0.0
	if plus {
		extra = itemAddrGap + itemRoundBtn
	}
	if plus && len(browserTabs(card)) > 1 {
		extra += itemAddrGap + itemPillW
	}
	return extra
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

// itemRound is a round head button: the pin's plate, its glyph in the soft ink.
func itemRound(c *ui.Context, k Ink, glyph, key, label string, click func()) ui.Element {
	b := ui.Box(c.Key(key)).Size(itemRoundBtn, itemRoundBtn).Radius(k.R(itemRoundBtn/2)).Background(k.GlassCard()).Border(1, k.Hair2).
		AlignItems(ui.Center).Justify(ui.Center).Label(label).Tooltip(label).Children(func() {
		k.CrGlyph(c, glyph, k.InkSoft, 12)
	})
	return tapButton(b, k.Ink, k.R(itemRoundBtn/2), false, click)
}

// itemBrowserWho is the head's name column for a page: its name over its address (a press edits it),
// then the + and the pill; editing, the field stands in the column's place. x, y is the column's
// corner, rule the head's height, nameW the room the address and its buttons share.
func (s *Store) itemBrowserWho(c *ui.Context, k Ink, t thing, card Card, g p6ItemHead, faceFont string, titleInk ui.Color, nameW float64, plus bool) {
	f := func(v float64) float32 { return float32(v) }
	b := s.chromeFor(card)
	if b.editing {
		At(s.browserAddressField(c, k, card).Size(f(max(80, nameW)), 26), g.who[0], (g.rule-26)/2)
		return
	}
	extra := itemAddrExtra(card, plus)
	wordsW := f(max(0, nameW-extra))
	address := itemAddress(t, card)
	At(ui.Row(c).Gap(f(itemAddrGap)).AlignItems(ui.Center).Children(func() {
		tapFeel(ui.Column(c).MinWidth(0).Children(func() {
			ui.Text(c, t.Title).Font(faceFont).FontSize(f(g.title)).FontWeight(600).LetterSpacing(f(g.title * 0.01)).LineHeight(1.15).TextColor(titleInk).SingleLine().MaxWidth(wordsW)
			ui.Text(c, address).Font(Mono).FontSize(f(g.line)).LetterSpacing(f(g.line * 0.06)).LineHeight(1.2).TextColor(k.Muted).SingleLine().MaxWidth(wordsW)
		}).Key("browser-idplate").Label("Address: "+activeBrowserTab(card).URL).Tooltip("Edit the address").
			OnClick(func() { s.browserEditAddress(card) }), k.Ink, 0)
		if plus {
			itemRound(c, k, "plus", "browser-New tab", "New tab", func() { s.patchBrowser(card.ID, addTabPatch(card, newTabID())) })
		}
		if plus && len(browserTabs(card)) > 1 { // a desk's head has no tabs' pill: the strip shows the tabs
			s.browserTabsPill(c, k, card).Height(f(itemRoundBtn)).Radius(k.R(itemRoundBtn / 2))
		}
	}), g.who[0], g.who[1])
}
