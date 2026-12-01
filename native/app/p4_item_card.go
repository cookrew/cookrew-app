package app

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"sync"

	"github.com/egoist/mygo/ui"
)

// P4 · pets/ItemPets.tsx · ItemCard, in the bar's frame (zoom/BarCards.tsx ·
// BarItemCard, zoom/agent-card.css · .item-card): the item's seal and name,
// what it is and who uses it and why the bar holds it, OPEN and ×; the page as
// a big thumbnail (page-parts.tsx · Page, zoom.css · .zv-big); the address or
// the note's opening lines; and the agents that use it.

// p4ItemCardW is .cr-pet-card.item-card's width (min(320px, 100vw − 16px)).
const p4ItemCardW = 320

var (
	p4NoteGlyphMu sync.Mutex
	p4NoteGlyphs  = map[ui.Color]*ui.SVG{}
)

// p4NoteGlyph is page-parts.tsx · NOTE_GLYPH in col: the sheet with its corner
// turned and two lines, stroked 1.3 with round joins (zoom.css · .zv-glyph).
func p4NoteGlyph(col ui.Color) *ui.SVG {
	p4NoteGlyphMu.Lock()
	defer p4NoteGlyphMu.Unlock()
	if g, ok := p4NoteGlyphs[col]; ok {
		return g
	}
	hex := fmt.Sprintf("#%02x%02x%02x", col.R, col.G, col.B)
	g := ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><g fill="none" stroke="` + hex +
		`" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"><path d="M2 1h5.5L10 3.5V11H2z"/><path d="M7.5 1v2.5H10M4 6h4M4 8h3"/></g></svg>`))
	p4NoteGlyphs[col] = g
	return g
}

// p4TurnedCorner is .zv-th.zv-big.note's corner: the clip takes the top
// right triangle (the card shows through), ::after shades the other half in
// hair-2 (linear-gradient 225deg, transparent 50%).
func p4TurnedCorner(k Ink, size float32) *ui.SVG {
	hex := func(c ui.Color) string { return fmt.Sprintf("#%02x%02x%02x", c.R, c.G, c.B) }
	s := strconv.FormatFloat(float64(size), 'f', -1, 32)
	return ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" width="` + s + `" height="` + s + `" viewBox="0 0 ` + s + ` ` + s + `">` +
		`<polygon points="0,0 ` + s + `,0 ` + s + `,` + s + `" fill="` + hex(k.Card) + `"/>` +
		`<polygon points="0,0 0,` + s + ` ` + s + `,` + s + `" fill="` + hex(k.Hair2) + `" fill-opacity="` + strconv.FormatFloat(float64(k.Hair2.A)/255, 'f', 3, 64) + `"/></svg>`))
}

// p4CardButton is .item-card .cr-pet-card-open / -x: paper, rounded 8, a 1.5
// hair-2 ring inside, 600 10px mono.
func p4CardButton(c *ui.Context, k Ink, word string, w float32) ui.Element {
	b := ui.Row(c).Height(24).Radius(8).Background(k.Paper).InsetShadow(0, 0, 0, 1.5, k.Hair2).AlignItems(ui.Center).Justify(ui.Center)
	if w > 0 {
		b = b.Width(w)
	} else {
		b = b.Padding(0, 8)
	}
	return b.Children(func() {
		p4WordUp(ui.Text(c, word).Font(Mono).FontSize(10).FontWeight(600).LetterSpacing(0.8).TextColor(k.Ink).NoWrap(), word)
	})
}

// p4WordUp lifts a button's word to where Chrome sets it: MyGo hangs
// JetBrains Mono a pixel lower in its box (two for the ×, a glyph whose ink
// sits on the math axis).
func p4WordUp(e ui.Element, word string) ui.Element {
	if word == "×" {
		return e.Translate(0, -2)
	}
	return e.Translate(0, -1)
}

// p4ItemPage is the card's page: Page (page-parts.tsx) big, 290 across — a
// note's sheet (120 high, its corner turned, its words centred down it) or a
// browser's bar and blank page (168 high).
func (s *Store) p4ItemPage(c *ui.Context, k Ink, it itemFace, w float32, open func()) ui.Element {
	label := "Open " + it.Kind + ": " + it.Title
	if it.Kind == "note" {
		return ui.Box(c).Width(w).Height(120).Radius(8).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Justify(ui.Center).
			Label(label).OnClick(open).Children(func() {
			ui.Column(c).FillWidth().Padding(14, 12, 0, 12).Gap(6).Children(func() {
				ui.Image(c, p4NoteGlyph(k.InkSoft)).Size(13, 13)
				ui.Text(c, it.Title).Font(Serif).FontSize(13).FontWeight(600).LineHeight(1.1).TextColor(k.Ink).SingleLine().Height(14.3).Translate(0, -3)
				line := it.Line
				if line == "" {
					line = "empty note"
				}
				ui.Text(c, line).Font(Mono).FontSize(10).LineHeight(1.2).TextColor(k.InkSoft).SingleLine().Height(12).Translate(0, -1)
				ui.Box(c).FillWidth().Height(1).Background(k.Hair2).Margin(2, 0, 0, 0)
				ui.Box(c).FillWidth().Height(1).Background(k.Hair2).Margin(2, 0, 0, 0)
			})
			ui.Image(c, p4TurnedCorner(k, 18)).Absolute().Right(0).Top(0).Size(18, 18)
		})
	}
	tint := tintOf(it.ID)
	// A button centres what it holds: the bar and the blank page stand in the middle of the 168.
	return ui.Column(c).Width(w).Height(168).Radius(8).Background(k.Paper).Shadow(0, 2, 8, 0, k.ShadowSm).InsetShadow(0, 0, 0, 1, k.Hair2).Justify(ui.Center).
		Label(label).OnClick(open).Children(func() {
		ui.Row(c).FillWidth().Height(20).Padding(0, 0, 0, 8).Gap(6).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
			ui.Box(c).Size(12, 12).Radius(6).Background(tint).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, it.Initial).Font(Mono).FontSize(7).FontWeight(600).LineHeight(1).TextColor(k.Card)
			})
			ui.Text(c, it.Host).Font(Mono).FontSize(9.5).TextColor(k.InkSoft).SingleLine().Translate(0, -1)
		})
		if img := s.browserStill(it.ID); img != nil {
			ui.Image(c, img).FillWidth().Height(148).Fit(ui.Cover)
			return
		}
		ui.Column(c).FillWidth().Padding(9, 10).Gap(7).Children(func() {
			ui.Box(c).FillWidth().Height(24).Radius(2).Background(tint).Opacity(0.85)
			ui.Box(c).FillWidth().Height(5).Radius(2).Background(k.Hair2)
			ui.Box(c).WidthPercent(70).Height(5).Radius(2).Background(k.Hair2)
		})
	})
}

// p4ItemCard is ItemCard's parts, w across (the card's content box).
func (s *Store) p4ItemCard(c *ui.Context, k Ink, it itemFace, crew map[string]FleetAgent, ctl petControls, onAgent func(string), since string, w float32) {
	var users []FleetAgent
	for _, id := range it.Owners {
		if a, ok := crew[id]; ok {
			users = append(users, a)
		}
	}
	ui.Row(c).FillWidth().Gap(12).AlignItems(ui.Center).Children(func() {
		seal := ui.Box(c).Size(52, 52).Radius(26).AlignItems(ui.Center).Justify(ui.Center)
		if it.Kind == "browser" {
			initial := it.Initial
			if initial == "" {
				initial = "·"
			}
			seal.Background(tintOf(it.ID)).Children(func() {
				ui.Text(c, initial).Font(Mono).FontSize(22).FontWeight(600).LineHeight(1).TextColor(k.Card)
			})
		} else {
			seal.Background(k.Paper).Children(func() {
				ui.Text(c, "¶").Font(Serif).FontSize(24).FontWeight(600).LineHeight(1).TextColor(k.InkSoft).Translate(0, -1)
			})
		}
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(4).Children(func() {
			ui.Text(c, it.Title).Font(Serif).FontSize(15).FontWeight(600).LineHeight(1.15).TextColor(k.Ink).SingleLine().Height(17.25).Translate(0, -2)
			// The meta line: what it is, who uses it, why the bar holds it, shrunk
			// into the column as CSS flex shrinks them and wrapped word by word at
			// line-height 1 (which MyGo's text will not set: it keeps a line at
			// the font's own height, so each line is a box of its own).
			used := "no agent"
			if len(users) > 0 {
				used = "used by " + strconv.Itoa(len(users))
			}
			mood := Caps(it.Kind)
			words := []string{used}
			if since != "" {
				words = append(words, since)
			}
			// The column: the content box less the seal, OPEN, × and their gaps.
			avail := float64(w) - 52 - 12 - p4MonoWidth("OPEN", 10, 0.8) - 16 - 12 - 24 - 12
			widths := p4MetaWidths(mood, words, avail)
			ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
				ui.Text(c, mood).Font(Mono).FontSize(10).FontWeight(500).LineHeight(1.2).LetterSpacing(1.2).TextColor(k.InkSoft).NoWrap().Translate(0, -1)
				for i, word := range words {
					col := k.InkSoft
					if i == 1 {
						col = k.Wait
					}
					ui.Column(c).Width(float32(widths[i+1])).Children(func() {
						for _, line := range p4WrapMono(word, widths[i+1], 10.5) {
							ui.Box(c).FillWidth().Height(10.5).Children(func() {
								ui.Text(c, line).Font(Mono).FontSize(10.5).TextColor(col).NoWrap().Translate(0, -2)
							})
						}
					})
				}
			})
		})
		open := "Open the note (or click its face again)"
		if it.Kind == "browser" {
			open = "Open the page (or click its face again)"
		}
		p4CardButton(c, k, "OPEN", 0).Label("OPEN").Tooltip(open).OnClick(ctl.Open)
		p4CardButton(c, k, "×", 24).Label("Close").OnClick(ctl.Close)
	})
	s.p4ItemPage(c, k, it, w, ctl.Open)
	if it.Kind == "browser" {
		line := it.Sub
		if line == "" {
			line = "about:blank"
		}
		ui.Text(c, line).Font(Mono).FontSize(10.5).LineHeight(1.2).TextColor(k.InkSoft).SingleLine().Height(12.6).Translate(0, -1).Tooltip(it.Line)
	} else if body := jsTrim(it.Body); body != "" {
		ui.Box(c).FillWidth().MaxHeight(110).Clip().Children(func() {
			ui.Text(c, body).Font(Serif).FontSize(12.5).LineHeight(1.45).TextColor(k.Ink).FillWidth()
		})
	}
	if len(users) > 0 {
		ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Wrap().Children(func() {
			ui.Text(c, "USED BY").Font(Mono).FontSize(10.5).LineHeight(1).LetterSpacing(1.26).TextColor(k.Muted).NoWrap()
			for _, u := range users[:min(4, len(users))] {
				ui.Row(c).Height(26).Padding(2, 8, 2, 2).Gap(5).Radius(13).Background(k.Paper).AlignItems(ui.Center).
					Label("Open " + u.Name).Tooltip("Open " + u.Name).OnClick(func() { onAgent(u.ID) }).Children(func() {
					Avatar(c, FaceOf(u.ID, HarnessOf(u.Harness), "idle", u.Orch, "regular"), 22)
					ui.Text(c, u.Name).Font(Serif).FontSize(11.5).FontWeight(600).LineHeight(1).TextColor(k.Ink).NoWrap().Translate(0, -1)
				})
			}
			if len(users) > 4 {
				ui.Text(c, "+"+strconv.Itoa(len(users)-4)).Font(Mono).FontSize(10.5).TextColor(k.Muted)
			}
		})
	}
}

// p4MonoWidth is a run of JetBrains Mono at size: 0.6em an advance, and the
// letter spacing after every character (CSS counts the last one too).
func p4MonoWidth(text string, size, spacing float64) float64 {
	n := float64(len([]rune(text)))
	return n * (0.6*size + spacing)
}

// p4MetaWidths is how CSS flex shrinks .cr-pet-card-meta's spans into avail
// (gap 10): each starts at its one-line width and gives back in proportion to
// it, none below its longest word (min-content), the frozen ones out of the
// sharing. The mood (10px, 0.12em) comes first, then the words at 10.5px.
func p4MetaWidths(mood string, words []string, avail float64) []float64 {
	basis := []float64{p4MonoWidth(mood, 10, 1.2)}
	floor := []float64{basis[0]}
	for _, w := range words {
		basis = append(basis, p4MonoWidth(w, 10.5, 0))
		longest := 0.0
		for _, part := range strings.Fields(w) {
			longest = math.Max(longest, p4MonoWidth(part, 10.5, 0))
		}
		floor = append(floor, longest)
	}
	out := append([]float64(nil), basis...)
	free := avail - 10*float64(len(basis)-1)
	for _, b := range basis {
		free -= b
	}
	if free >= 0 {
		return out
	}
	frozen := make([]bool, len(out))
	for {
		var share float64
		left := avail - 10*float64(len(basis)-1)
		for i := range out {
			if frozen[i] {
				left -= out[i]
			} else {
				left -= basis[i]
				share += basis[i]
			}
		}
		if share == 0 {
			return out
		}
		clamped := false
		for i := range out {
			if frozen[i] {
				continue
			}
			out[i] = basis[i] + left*basis[i]/share
			if out[i] < floor[i] {
				out[i], frozen[i], clamped = floor[i], true, true
			}
		}
		if !clamped {
			return out
		}
	}
}

// p4WrapMono breaks a mono run of size into the lines CSS wraps it to at
// width: greedily at spaces; a word wider than the line keeps a line of its own.
func p4WrapMono(text string, width, size float64) []string {
	var lines []string
	line := ""
	for _, word := range strings.Fields(text) {
		try := word
		if line != "" {
			try = line + " " + word
		}
		if line != "" && p4MonoWidth(try, size, 0) > width+0.01 {
			lines = append(lines, line)
			line = word
			continue
		}
		line = try
	}
	if line != "" {
		lines = append(lines, line)
	}
	return lines
}
