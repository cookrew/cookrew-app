package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// The one card both full views stand on (owner 12-15: 「artifacts和agents fullview交互风格上保持统一」,
// 「继承自同一卡片」): an agent's sheet (full.go · agentSheet) and an artifact's (item.go ·
// stageItem) are the same card, and differ only in what they hold:
//
//   - the frame: the POI monitor, glass, or the paper card, its hairline edge inside and its shadow;
//   - the head's keys: back, full screen where the view can give the stage back, and close, in one
//     pill at the head's right; × closes the view on both, it never deletes (retiring an agent and
//     removing an artifact are the ⋯ menu's);
//   - the pager's arrows: they stop at the deck's ends, faded, rather than wrap;
//   - every key, arrow and pip in the press language (tap_feel.go).

// fullCardLook is what the card's frame gives what it holds.
type fullCardLook struct {
	poi        bool
	faceFont   string
	titleInk   ui.Color
	bodyRadius float32 // a body's corners inside the card (a terminal, a page)
	keyRadius  float32 // a round key's on the head: none on the square POI monitor
}

// fullCard is the card's frame, sw by sh: the POI monitor's, glass's, or the paper card's.
func (s *Store) fullCard(c *ui.Context, k Ink, sw, sh float64) (ui.Element, fullCardLook) {
	sheet := ui.Box(c).Size(float32(sw), float32(sh))
	if s.pageSkin() == "poi" {
		return poiFrame(sheet, k), fullCardLook{poi: true, faceFont: k.Face, titleInk: k.Ink}
	}
	if _, _, _, glassMark := glassOf(k); glassMark != nil {
		sheet = glassSheet(sheet, k)
	} else {
		sheet = sheet.Background(k.Card).Radius(k.R(16))
	}
	sheet = sheet.InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 14, 40, 0, k.shadow(k.Shadow))
	return sheet, fullCardLook{faceFont: k.face(), titleInk: k.Ink, bodyRadius: 12, keyRadius: fullKeyD / 2}
}

// cardKey is one of the head's keys: its key, its words (label and tooltip), its glyph and its press.
type cardKey struct {
	id, label string
	glyph     func(c *ui.Context, k Ink, col ui.Color)
	do        func()
}

// cardKeysW is the pill's width for n keys.
func cardKeysW(n int) float64 { return float64(n)*fullKeyD + float64(n-1)*2 + 4 }

// cardKeyEl is one round key of a head pill: its glyph in the soft ink, its words as its tip.
func cardKeyEl(c *ui.Context, k Ink, key cardKey) ui.Element {
	el := ui.Box(c).Size(fullKeyD, fullKeyD).Radius(k.R(fullKeyD / 2)).AlignItems(ui.Center).Justify(ui.Center).
		Key(key.id).Label(key.label).Tooltip(key.label).Children(func() { key.glyph(c, k, k.InkSoft) })
	return tapButton(el, k.Ink, k.R(fullKeyD/2), false, key.do)
}

// keyWord is a key whose glyph is a character in the card's face (‹, ×).
func keyWord(t string, size float32) func(c *ui.Context, k Ink, col ui.Color) {
	return func(c *ui.Context, k Ink, col ui.Color) {
		ui.Text(c, t).Font(k.face()).FontSize(size).FontWeight(600).LineHeight(1).TextColor(col).Translate(0, -1)
	}
}

// keyGlyph is a key drawn from the glyph set (crglyph.go).
func keyGlyph(name string) func(c *ui.Context, k Ink, col ui.Color) {
	return func(c *ui.Context, k Ink, col ui.Color) { k.CrGlyph(c, name, col, 14) }
}

// backKey and closeKey are the two keys every card has.
func backKey(id, where string, do func()) cardKey {
	return cardKey{id: id, label: "Back to " + where, glyph: keyWord("‹", 19), do: do}
}

func closeKey(id, name string, do func()) cardKey {
	return cardKey{id: id, label: "Close " + name, glyph: keyWord("×", 17), do: do}
}

// deckArrow is one of a pager's arrows (deck.css · .cr-deck-arrow): it steps the deck by d,
// or, at the deck's end that way, stands faded and takes no press.
func deckArrow(c *ui.Context, k Ink, key, glyph, label string, off bool, step func()) {
	b := ui.Box(c).Size(24, 22).Radius(k.R(7)).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, glyph).Font(Mono).FontSize(13).TextColor(k.Ink)
	}).Key(key).Label(label)
	if off {
		b.Opacity(deckArrowOff)
		return
	}
	tapButton(b, k.Ink, k.R(7), false, step)
}

// deckArrowOff is an arrow at the deck's end (DeckPager: disabled at .35).
const deckArrowOff = 0.35

// pipPress gives a pager's pip the press language: the veil round its dot, the width of its slot.
func pipPress(pip ui.Element, k Ink) ui.Element { return tapFeel(pip, k.Ink, k.R(12)) }

// closeItem leaves the artifact in full for the Agents page, whatever the trail says:
// the artifact's ×, as the agent's (closeFull).
func (s *Store) closeItem() {
	s.trail = nil
	s.closeCast()
	s.noteEdit = nil
	s.browser.full = false
	s.shutFull()
	s.full, s.item, s.card, s.fullMax = "", "", "", false
	s.stop = StopAgents
}

// itemMoreRows is the open artifact's own block of the menu, as the agent's (p2_full_more.go ·
// fullMoreRows): its name as the group head, each holder, a page's way to a real browser, Back
// (Esc) and Remove. Its faces at the head's top right open it, as the bar's ⋯ does.
func (s *Store) itemMoreRows(c *ui.Context, k Ink) {
	_, things, byID := s.itemDeck()
	t, ok := things[s.item]
	if !ok {
		return
	}
	id := t.ID
	ui.Column(c).FillWidth().Children(func() {
		ui.Text(c, strings.ToUpper(t.Title)).Font(Mono).FontSize(8).LineHeight(1.25).LetterSpacing(0.8).TextColor(k.Muted).
			Padding(8, 8, 3, 8).SingleLine().FillWidth()
		row := func(icon, label string, press func()) {
			r := ui.Row(c).FillWidth().MinHeight(32).Padding(6, 8).Gap(9).AlignItems(ui.Center).Label(label).Key("more-" + label).Children(func() {
				k.CrGlyph(c, icon, k.Ink, 13)
				s.moreLabel(c, k, label)
			})
			tapButton(r, k.Ink, 0, false, press)
		}
		for _, o := range t.owners {
			if a, ok := byID[o]; ok {
				row("agent", "Open "+a.Name, func() {
					s.moreOpen = false
					s.openFull(a.ID)
				})
			}
		}
		if t.Kind == "browser" {
			card := itemBrowserCard(t, s.itemCard(id))
			if plan := s.externalPlanFor(&card, activeBrowserTab(card).URL); plan.act != extOff {
				row("external", "Open in your browser", func() {
					s.moreOpen = false
					s.runExternal(plan, &card)
				})
			}
		}
		row("collapse", "Back", func() {
			s.moreOpen = false
			s.openItem("")
		})
		// The confirm first (confirm.go), then the artifact goes: the sheet's × only closes the view.
		row("close", "Remove artifact", func() {
			s.moreOpen = false
			s.closing, s.closeErr = id, ""
		})
	})
	ui.Box(c).FillWidth().Height(1).Background(k.Rule).Margin(0, 0, 4, 0)
}
