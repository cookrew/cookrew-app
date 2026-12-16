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
	p4NoteGlyphMu     sync.Mutex
	p4NoteGlyphs      = map[ui.Color]*ui.SVG{}
	tp4PageGlyphCache = map[ui.Color]*ui.SVG{}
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
	b := ui.Row(c).Height(24).Radius(k.R(8)).Background(k.Paper).InsetShadow(0, 0, 0, 1.5, k.Hair2).AlignItems(ui.Center).Justify(ui.Center)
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
		return tapFeel(ui.Box(c).Width(w).Height(120).Radius(k.R(8)).Background(k.GlassCard()).InsetShadow(0, 0, 0, 1, k.Hair2).Justify(ui.Center).
			Label(label).OnClick(open), k.Ink, k.R(8)).Children(func() {
			ui.Column(c).FillWidth().Padding(14, 12, 0, 12).Gap(6).Children(func() {
				ui.Image(c, p4NoteGlyph(k.InkSoft)).Size(13, 13)
				ui.Text(c, it.Title).Font(k.face()).FontSize(13).FontWeight(600).LineHeight(1.1).TextColor(k.Ink).SingleLine().Height(14.3).Translate(0, -3)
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
	tint := k.tintFill(it.ID)
	// A button centres what it holds: the bar and the blank page stand in the middle of the 168.
	return tapFeel(ui.Column(c).Width(w).Height(168).Radius(k.R(8)).Background(k.GlassCard()).Shadow(0, 2, 8, 0, k.shadow(k.ShadowSm)).InsetShadow(0, 0, 0, 1, k.Hair2).Justify(ui.Center).
		Label(label).OnClick(open), k.Ink, k.R(8)).Children(func() {
		ui.Row(c).FillWidth().Height(20).Padding(0, 0, 0, 8).Gap(6).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
			ui.Box(c).Size(12, 12).Radius(k.R(6)).Background(tint).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, it.Initial).Font(Mono).FontSize(7).FontWeight(600).LineHeight(1).TextColor(k.onTint(it.ID))
			})
			ui.Text(c, it.Host).Font(Mono).FontSize(9.5).TextColor(k.InkSoft).SingleLine().Translate(0, -1)
		})
		if img := s.browserStill(it.ID); img != nil {
			ui.Image(c, img).FillWidth().Height(148).Fit(ui.Cover)
			return
		}
		ui.Column(c).FillWidth().Padding(9, 10).Gap(7).Children(func() {
			ui.Box(c).FillWidth().Height(24).Radius(k.R(2)).Background(tint).Opacity(0.85)
			ui.Box(c).FillWidth().Height(5).Radius(k.R(2)).Background(k.Hair2)
			ui.Box(c).WidthPercent(70).Height(5).Radius(k.R(2)).Background(k.Hair2)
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
		seal := ui.Box(c).Size(52, 52).Radius(k.R(26)).AlignItems(ui.Center).Justify(ui.Center)
		if it.Kind == "browser" {
			initial := it.Initial
			if initial == "" {
				initial = "·"
			}
			seal.Background(k.tintFill(it.ID)).Children(func() {
				ui.Text(c, initial).Font(Mono).FontSize(22).FontWeight(600).LineHeight(1).TextColor(k.onTint(it.ID))
			})
		} else {
			seal.Background(k.Paper).Children(func() {
				ui.Text(c, "¶").Font(k.face()).FontSize(24).FontWeight(600).LineHeight(1).TextColor(k.InkSoft).Translate(0, -1)
			})
		}
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(4).Children(func() {
			ui.Text(c, it.Title).Font(k.face()).FontSize(15).FontWeight(600).LineHeight(1.15).TextColor(k.Ink).SingleLine().Height(17.25).Translate(0, -2)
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
		tapFeel(p4CardButton(c, k, "OPEN", 0).Label("OPEN").Tooltip(open).OnClick(ctl.Open), k.Ink, 0)
		tapFeel(p4CardButton(c, k, "×", 24).Label("Close").OnClick(ctl.Close), k.Ink, 0)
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
			ui.Text(c, body).Font(k.face()).FontSize(12.5).LineHeight(1.45).TextColor(k.Ink).FillWidth()
		})
	}
	if len(users) > 0 {
		ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Wrap().Children(func() {
			ui.Text(c, "USED BY").Font(Mono).FontSize(10.5).LineHeight(1).LetterSpacing(1.26).TextColor(k.Muted).NoWrap()
			for _, u := range users[:min(4, len(users))] {
				tapFeel(ui.Row(c).Height(26).Padding(2, 8, 2, 2).Gap(5).Radius(k.R(13)).Background(k.Paper).AlignItems(ui.Center).
					Label("Open "+u.Name).Tooltip("Open "+u.Name).OnClick(func() { onAgent(u.ID) }), k.Ink, k.R(13)).Children(func() {
					Avatar(c, FaceOf(u.ID, HarnessOf(u.Harness), "idle", u.Orch, "regular"), 22)
					ui.Text(c, u.Name).Font(k.face()).FontSize(11.5).FontWeight(600).LineHeight(1).TextColor(k.Ink).NoWrap().Translate(0, -1)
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

// p4Thumb is a page an agent's card shows (zoom-model.ts · ItemView, the
// parts the card draws).
type p4Thumb struct {
	ID, Kind, Title, Host, Tint, Initial string
	// Line is a note's first line (ItemView.line; another machine's card sends none).
	Line string
}

// p4CardThumbs is AgentCardPlate's pages: up to CARD_THUMBS small pages
// (zoom.css · .zv-lk > .zv-th, 70×46) at CARD_POSE.thumb(k) — 17 + 79k across,
// 148 down in the card's own box — each with its coin (its initial on its
// tint, or the note glyph) at its corner, all at the card's scale L.
func p4CardThumbs(c *ui.Context, k Ink, L func(float64) float32, items []p4Thumb, open func(string)) {
	for i, it := range items[:min(3, len(items))] {
		x, y := float64(L(17+79*float64(i))), float64(L(148))
		tint := ParseColor(it.Tint)
		if it.Tint == "" {
			tint = k.tintFill(it.ID)
		}
		initial := it.Initial
		if initial == "" {
			initial = itemInitial(it.Title)
		}
		At(tapFeel(p4SmallPage(c, k, L, it, tint).Label("Open "+it.Kind+": "+it.Title).Tooltip(it.Title).OnClick(func() { open(it.ID) }), k.Ink, 0), x, y)
		// The coin: 22 at (−11, −11) of the thumb's centre point, moved (−27, −18) and scaled 0.45.
		d := L(22 * 0.45)
		coin := ui.Box(c).Size(d, d).Radius(k.R(d/2)).Shadow(0, 0, 0, L(2*0.45), k.shadow(k.Paper)).AlignItems(ui.Center).Justify(ui.Center)
		if it.Kind == "browser" {
			coin = coin.Background(tint).Children(func() {
				ui.Text(c, initial).Font(Mono).FontSize(L(10 * 0.45)).FontWeight(600).LineHeight(1).TextColor(k.onTint(it.ID))
			})
		} else {
			coin = coin.Background(k.Card).InsetShadow(0, 0, 0, L(0.45), k.Hair2).Children(func() {
				ui.Image(c, p4NoteGlyph(k.Ink)).Size(L(11*0.45), L(11*0.45))
			})
		}
		At(coin, x+float64(L(3.05)), y+float64(L(0.05)))
	}
	// A page wired or unwired while the card is up must not move the reply box's
	// id after the strip (steady.go): each empty slot holds its page and its coin.
	for range 3 - min(3, len(items)) {
		steadyGap(c)
		steadyGap(c)
	}
}

// p4SmallPage is Page (page-parts.tsx) small: a browser's bar (11, its host
// at 6.5) over a blank page (a tinted head and two rules), or a note's sheet
// with its corner turned (10) and its title and first line.
func p4SmallPage(c *ui.Context, k Ink, L func(float64) float32, it p4Thumb, tint ui.Color) ui.Element {
	w, h := L(70), L(46)
	if it.Kind == "note" {
		return ui.Box(c).Size(w, h).Radius(k.R(L(5))).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
			ui.Column(c).FillWidth().Padding(L(13), L(6), 0, L(6)).Gap(L(3)).Children(func() {
				// Each line its CSS line box (MyGo keeps the face's own line height otherwise).
				ui.Text(c, it.Title).Font(k.face()).FontSize(L(7.5)).FontWeight(600).LineHeight(1.1).TextColor(k.Ink).SingleLine().Height(L(7.5 * 1.1))
				// page-parts.tsx · Page: a note's sheet says its first line, or that it is empty.
				line := it.Line
				if line == "" {
					line = "empty note"
				}
				ui.Text(c, line).Font(Mono).FontSize(L(6.5)).LineHeight(1.2).TextColor(k.InkSoft).SingleLine().Height(L(6.5 * 1.2))
				ui.Box(c).FillWidth().Height(L(1)).Background(k.Hair2).Margin(L(2), 0, 0, 0)
				ui.Box(c).FillWidth().Height(L(1)).Background(k.Hair2).Margin(L(2), 0, 0, 0)
			})
			ui.Image(c, p4TurnedCorner(k, L(10))).Absolute().Right(0).Top(0).Size(L(10), L(10))
		})
	}
	return ui.Column(c).Size(w, h).Radius(k.R(L(5))).Background(k.Paper).Shadow(0, L(2), L(6), 0, k.shadow(k.ShadowSm)).InsetShadow(0, 0, 0, 1, k.Hair2).Clip().Children(func() {
		ui.Row(c).FillWidth().Height(L(11)).Padding(0, 0, 0, L(14)).Gap(L(4)).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
			ui.Text(c, it.Host).Font(Mono).FontSize(L(6.5)).LineHeight(1).TextColor(k.InkSoft).NoWrap().Translate(0, -L(1))
		})
		ui.Box(c).FillWidth().Height(1).Background(k.Hair)
		ui.Column(c).FillWidth().Padding(L(4), L(5)).Gap(L(3)).Children(func() {
			ui.Box(c).FillWidth().Height(L(9)).Radius(k.R(L(2))).Background(tint).Opacity(0.85)
			ui.Box(c).FillWidth().Height(L(3)).Radius(k.R(L(2))).Background(k.Hair2)
			ui.Box(c).WidthPercent(70).Height(L(3)).Radius(k.R(L(2))).Background(k.Hair2)
		})
	})
}

// p4WrapLines breaks text into the lines CSS wraps it to at width (greedy, at
// spaces; a word wider than the line keeps one of its own), measured in the
// face it is drawn in.
func p4WrapLines(c *ui.Context, text string, sp ui.Span, width float32) []string {
	var lines []string
	line := ""
	fits := func(s string) bool {
		sp.Text = s
		w, _ := c.MeasureText(0, sp)
		return w <= width+0.01
	}
	// Each paragraph its own (white-space: pre-wrap's breaks; a blank one keeps its line).
	for _, para := range strings.Split(text, "\n") {
		line = ""
		for _, word := range strings.Fields(para) {
			try := word
			if line != "" {
				try = line + " " + word
			}
			if line != "" && !fits(try) {
				lines = append(lines, line)
				line = word
				continue
			}
			line = try
		}
		lines = append(lines, line)
	}
	return lines
}

// p4Lines draws wrapped text as Chrome sets it: the block as tall as its lines
// at the fractional line height lh, line i at round(i·lh) — where Chrome's
// glyphs land — rather than where MyGo rounds a wrapped text's later lines (a
// pixel lower once lh has a fraction); lift raises the ink as MyGo hangs the
// face lower than Chrome.
func p4Lines(c *ui.Context, text string, sp ui.Span, width, lh, lift float32) ui.Element {
	lines := p4WrapLines(c, text, sp, width)
	return ui.Box(c).Width(width).Height(lh * float32(len(lines))).Children(func() {
		for i, line := range lines {
			t := ui.Text(c, line).Font(sp.Font).FontSize(sp.Size).TextColor(sp.Color).NoWrap().Height(lh).
				Absolute().Left(0).Top(float32(math.Round(float64(lh)*float64(i))) - lift)
			if sp.Weight != 0 {
				t.FontWeight(sp.Weight)
			}
		}
	})
}

// p4AgentThumbs is an agent's pages as its card shows them: its browsers and
// notes in terminal-attachments.ts · attachmentIndex's order (the canvas's
// cables, last first, each page once), drawn as itemViewOf draws them.
func (s *Store) p4AgentThumbs(a FleetAgent) []p4Thumb {
	// No canvas read yet (a first read or a switch that failed): no pages to show.
	if s.Workspace == nil {
		return nil
	}
	byID := map[string]Card{}
	for _, n := range s.Workspace.Nodes {
		byID[n.ID] = n
	}
	var out []p4Thumb
	seen := map[string]bool{}
	conns := s.Workspace.Connections
	for i := len(conns) - 1; i >= 0; i-- {
		for _, pair := range [][2]string{{conns[i].A, conns[i].B}, {conns[i].B, conns[i].A}} {
			if pair[0] != a.ID || seen[pair[1]] {
				continue
			}
			if t, ok := byID[pair[0]]; !ok || t.Kind != "terminal" {
				continue
			}
			n, ok := byID[pair[1]]
			if !ok {
				continue
			}
			if it, ok := itemFaceOf(n, nil); ok {
				seen[n.ID] = true
				out = append(out, p4Thumb{ID: it.ID, Kind: it.Kind, Title: it.Title, Host: it.Host, Initial: it.Initial, Line: it.Line})
			}
		}
	}
	return out
}

// p4CardBody is CardBody.tsx in zoom.css's frame: the latest block 228 wide
// at 16px lines, four of them (64) over a strip of pages, 132 with none; cut
// words fade out over their last 22 with "more" at the corner, which unfolds
// them over the pages (and "less" folds them). Unfolded, they scroll under a
// wheel or a finger with 22 to spare under the last line for "less"
// (zoom.css · .zv-body.open .zv-words). words is what unfolds ("" for
// nothing: working, just sent); the block's own lines are body's.
func (s *Store) p4CardBody(c *ui.Context, k Ink, L func(float64) float32, id, words string, roomy bool, body func()) {
	open := words != "" && s.unfolded[id] == words
	room := L(64)
	if roomy || open {
		room = L(132)
	}
	frame := ui.Box(c).Width(L(228)).MaxHeight(room).Clip()
	if open {
		frame.ZIndex(9).Background(k.Card)
	} else {
		delete(s.unfoldScroll, id)
	}
	var inner ui.Element
	frame.Children(func() {
		if !open {
			inner = ui.Column(c).Width(L(228)).Children(body)
			return
		}
		ui.Scroll(c.Key("card-words-scroll")).Width(L(228)).MaxHeight(room).TrackScroll(s.unfoldScrollOf(id)).Children(func() {
			inner = ui.Column(c).Width(L(228)).Padding(0, 0, L(22), 0).Children(body)
		})
	})
	h := inner.Bounds().H
	if h == 0 {
		c.Invalidate()
	}
	cut := h > room+1
	if words == "" || !(cut || open) {
		return
	}
	toggle := func() {
		if s.unfolded == nil {
			s.unfolded = map[string]string{}
		}
		if open {
			delete(s.unfolded, id)
		} else {
			s.unfolded[id] = words
		}
	}
	tapFeel(frame.OnClick(toggle), k.Ink, 0)
	frame.Children(func() {
		if !open {
			ui.Box(c).Absolute().Left(0).Right(0).Bottom(0).Height(L(22)).PassThrough().Gradient(k.Card.Alpha(0), k.Card, 180)
		}
		word := map[bool]string{true: "less", false: "more"}[open]
		ui.Box(c).Absolute().Right(0).Bottom(0).Padding(L(1), 0, L(1), L(8)).Background(k.Card).Shadow(L(-6), 0, L(6), 0, k.shadow(k.Card)).
			Label(map[bool]string{true: "Show less of the reply", false: "Show the whole reply"}[open]).OnClick(toggle).Children(func() {
			ui.Text(c, word).Font(Mono).FontSize(L(10)).FontWeight(600).TextColor(k.SealText).Height(L(14)).NoWrap()
		})
	})
}

// unfoldScrollOf is where agent id's unfolded body is scrolled, from its top on a fresh unfold.
func (s *Store) unfoldScrollOf(id string) *ui.ScrollState {
	if s.unfoldScroll == nil {
		s.unfoldScroll = map[string]*ui.ScrollState{}
	}
	st, ok := s.unfoldScroll[id]
	if !ok {
		st = &ui.ScrollState{}
		s.unfoldScroll[id] = st
	}
	return st
}
