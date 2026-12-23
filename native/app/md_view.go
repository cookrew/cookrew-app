package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// Markdown draws a reply (MarkdownText.tsx, transcript-paper.css): its
// paragraphs in the body's serif at 13.5/1.5, lists with the ▸ marker, code
// in the mono on the darker cream, emphasis in the transcript's deep amber.

const (
	mdSize = 13.5
	mdLine = 1.5
)

// glowOf is transcript-paper.css's --phos-glow: a deep amber on paper.
func glowOf(k Ink) ui.Color {
	if k.Dark && k.sorbet != nil {
		return k.sorbet.butterA // its Gold is the ink: code and links keep an amber of their own
	}
	if k.Dark {
		return k.Gold
	}
	return ui.RGB(0x8a, 0x4b, 0x00)
}

// mdSpans flattens inlines into spans in a base font.
func mdSpans(k Ink, nodes []MdInline, font string, weight int, italic bool, color ui.Color) []ui.Span {
	return mdSpansAt(k, deskType, nodes, font, weight, italic, color)
}

// mdType is a reply's type sizes: its words and its code in running text.
// seen, when set, hears each run of words as it is drawn, for a finger to hold (say_hold.go).
type mdType struct {
	size, code float32
	seen       func(saidPiece)
}

// note tells seen of el, which draws spans in at most w at the line height given.
func (t mdType) note(el ui.Element, w, line float32, whole bool, spans func() []ui.Span) {
	if t.seen == nil {
		return
	}
	t.seen(saidPiece{el: el, whole: whole, shape: func() (*ui.TextLayout, string) {
		runs := spans()
		words := ""
		for _, r := range runs {
			words += r.Text
		}
		return ui.ShapeRichText(runs, ui.Font{Family: runs[0].Font, Size: runs[0].Size, LineHeight: line}, w), words
	}})
}

var (
	deskType = mdType{size: mdSize, code: 12}
	// phoneType is phone-type.css's transcript: what was said at body 13, code a step down at control 11.
	phoneType = mdType{size: 13, code: 11}
)

// mdSpansAt is mdSpans at the sizes t.
func mdSpansAt(k Ink, t mdType, nodes []MdInline, font string, weight int, italic bool, color ui.Color) []ui.Span {
	var out []ui.Span
	for _, n := range nodes {
		switch n.Type {
		case "text":
			out = append(out, ui.Span{Text: n.Value, Font: font, Size: t.size, Weight: weight, Italic: italic, Color: color})
		case "code":
			out = append(out, ui.Span{Text: n.Value, Font: Mono, Size: t.code, Color: glowOf(k), Background: k.Paper2, Radius: 2, PaddingX: 3})
		case "strong":
			out = append(out, mdSpansAt(k, t, n.Children, font, 600, italic, color)...)
		case "em":
			out = append(out, mdSpansAt(k, t, n.Children, font, weight, true, color)...)
		case "link":
			// A span cannot be a link: here its label reads as plain words, and
			// mdInlineText draws it clickable wherever the reply is written.
			out = append(out, mdSpansAt(k, t, n.Children, font, weight, italic, color)...)
		}
	}
	if len(out) == 0 {
		out = append(out, ui.Span{Text: " ", Font: font, Size: t.size})
	}
	return out
}

// hasLink reports whether an inline tree holds a link.
func hasLink(nodes []MdInline) bool {
	for _, n := range nodes {
		if n.Type == "link" || hasLink(n.Children) {
			return true
		}
	}
	return false
}

// mdInlineText is a reply's inline words as one RichText: spans, or, when a link
// is among them, elements inside the paragraph — ui.Span cannot link and the
// paragraph's ui.Link can, so [label](url) is a link to click.
func mdInlineText(c *ui.Context, k Ink, t mdType, nodes []MdInline, font string, weight int, italic bool, color ui.Color) ui.Element {
	if !hasLink(nodes) {
		return ui.RichText(c, mdSpansAt(k, t, nodes, font, weight, italic, color)...)
	}
	return ui.RichText(c).Children(func() { mdInlineIn(c, k, t, nodes, font, weight, italic, color) })
}

// mdInlineIn builds mdInlineText's elements: each run its own text over the
// paragraph's, a link in the transcript's deep amber, underlined. A code span
// keeps its mono, size and cream (inline boxes pad nothing here).
func mdInlineIn(c *ui.Context, k Ink, t mdType, nodes []MdInline, font string, weight int, italic bool, color ui.Color) {
	for _, n := range nodes {
		switch n.Type {
		case "text":
			if n.Value != "" {
				e := ui.Text(c, n.Value).Font(font).FontSize(t.size).FontWeight(weight).TextColor(color)
				if italic {
					e.Italic()
				}
			}
		case "code":
			e := ui.Text(c, n.Value).Font(Mono).FontSize(t.code).TextColor(glowOf(k)).TextBackground(k.Paper2)
			if italic {
				e.Italic()
			}
		case "strong":
			mdInlineIn(c, k, t, n.Children, font, 600, italic, color)
		case "em":
			mdInlineIn(c, k, t, n.Children, font, weight, true, color)
		case "link":
			link := ui.Link(c, "", n.Href).Font(font).FontSize(t.size).FontWeight(weight).TextColor(glowOf(k)).Underline()
			if italic {
				link.Italic()
			}
			link.Children(func() { mdInlineIn(c, k, t, n.Children, font, weight, italic, glowOf(k)) })
		}
	}
}

// mdMargins are a block's CSS margins, top and bottom, in DIPs: adjacent
// ones collapse to the larger, as in the page.
func mdMargins(b MdBlock) (top, bottom float32) { return mdMarginsAt(b, mdSize) }

// mdMarginsAt is mdMargins for words at mdSize.
func mdMarginsAt(b MdBlock, mdSize float32) (top, bottom float32) {
	switch b.Type {
	case "paragraph":
		return 0, mdSize * 0.4
	case "heading":
		return mdSize * 0.55, mdSize * 0.25
	case "list":
		return mdSize * 0.2, mdSize * 0.4
	case "code":
		return 2, mdSize*0.4 + 2
	}
	return 2, mdSize * 0.4
}

// Markdown draws an agent's words in the chat, src at most w wide: it takes the
// width its lines need, as a bubble shrinks to its words. Its paragraphs and
// headings wear the skin's display face (.zv-fullview .ctx-block-reply p,
// --fv-serif: k.face()), its list items the bubble's body face (k.bodyFace()).
func Markdown(c *ui.Context, k Ink, src string, w float32) {
	markdownIn(c, k, src, w, k.face(), k.bodyFace(), mdLine, false)
}

// SerifMarkdown is Markdown for a page that keeps the app's serif whatever the
// skin (an artifact's markdown, on its white page): paragraphs and headings in
// the serif, list items in the sans. A chat's words go through Markdown.
// PhoneMarkdown is Markdown at a phone's transcript sizes (phone-type.css).
func PhoneMarkdown(c *ui.Context, k Ink, src string, w float32) { phoneMarkdownSeen(c, k, src, w, nil) }

// phoneMarkdownSeen is PhoneMarkdown telling seen each run of words it draws.
func phoneMarkdownSeen(c *ui.Context, k Ink, src string, w float32, seen func(saidPiece)) {
	t := phoneType
	t.seen = seen
	markdownAt(c, k, t, src, w, k.face(), k.bodyFace(), mdLine, false)
}

func SerifMarkdown(c *ui.Context, k Ink, src string, w float32) {
	markdownIn(c, k, src, w, Serif, Sans, mdLine, false)
}

// markdownIn is Markdown with its paragraphs' and headings' face (body), the list
// items' face and the line height given: the log look sets the whole reply in the
// skin's display face at 1.45 (full-views.css · .look-log .ctx-block-reply *,
// --fv-serif; k.face() here, the serif for a skin without a VI). inlineFirst: a first paragraph is inline
// there (transcript-paper.css · .look-log .md > p:first-child), so its bottom
// margin is not kept.
func markdownIn(c *ui.Context, k Ink, src string, w float32, body, itemFont string, line float32, inlineFirst bool) {
	markdownAt(c, k, deskType, src, w, body, itemFont, line, inlineFirst)
}

// markdownAt is markdownIn at the type sizes t.
func markdownAt(c *ui.Context, k Ink, t mdType, src string, w float32, body, itemFont string, line float32, inlineFirst bool) {
	mdSize := t.size
	blocks := ParseMarkdown(src)
	ui.Column(c).MaxWidth(w).Children(func() {
		prevBottom := float32(0)
		for i, b := range blocks {
			top, bottom := mdMarginsAt(b, mdSize)
			gap := max(prevBottom, top)
			if i == 0 {
				gap = 0 // the reply's first child has no margin (.md > :first-child)
			}
			prevBottom = bottom
			if i == 0 && inlineFirst && b.Type == "paragraph" {
				prevBottom = 0
			}
			switch b.Type {
			case "paragraph":
				el := mdInlineText(c, k, t, b.Children, body, 400, false, k.Ink).LineHeight(line).Wrap().MaxWidth(w).Margin(gap, 0, 0, 0)
				t.note(el, w, line, false, func() []ui.Span { return mdSpansAt(k, t, b.Children, body, 400, false, k.Ink) })
			case "heading":
				size := map[int]float32{1: 1.15, 2: 1.07}[b.Level]
				if size == 0 {
					size = 1
				}
				marker := strings.Repeat("#", min(b.Level, 3)) + " "
				ht := mdType{size: mdSize * size, code: mdSize * size}
				spans := append([]ui.Span{{Text: marker, Font: body, Weight: 600, Color: k.Muted}},
					mdSpansAt(k, t, b.Children, body, 600, false, k.Ink)...)
				for j := range spans {
					spans[j].Size = mdSize * size
				}
				if hasLink(b.Children) {
					el := ui.RichText(c).Children(func() {
						ui.Text(c, marker).Font(body).FontSize(ht.size).FontWeight(600).TextColor(k.Muted)
						mdInlineIn(c, k, ht, b.Children, body, 600, false, k.Ink)
					}).LineHeight(1.3).Wrap().MaxWidth(w).Margin(gap, 0, 0, 0)
					t.note(el, w, 1.3, false, func() []ui.Span { return spans })
					break
				}
				el := ui.RichText(c, spans...).LineHeight(1.3).Wrap().MaxWidth(w).Margin(gap, 0, 0, 0)
				t.note(el, w, 1.3, false, func() []ui.Span { return spans })
			case "list":
				ui.Column(c).MaxWidth(w).Margin(gap, 0, 0, 0).Children(func() {
					for n, item := range b.Items {
						marker := "▸"
						indent := float32(mdSize * 1.2)
						if b.Ordered {
							marker = itoa(n+1) + "."
							indent = mdSize * 1.5
						}
						// Items' .1em margins collapse between them.
						itemGap := float32(mdSize * 0.1)
						if n == 0 {
							itemGap = 0
						}
						ui.Row(c).MaxWidth(w).Margin(itemGap, 0, 0, 0).AlignItems(ui.Start).Children(func() {
							ui.Box(c).Width(indent).Height(mdSize * line).Children(func() {
								if b.Ordered {
									ui.Text(c, marker).Font(Sans).FontSize(mdSize).LineHeight(line).TextColor(k.Muted)
								} else {
									// JetBrains Mono has ▸; Inter does not, and a browser has no font to fall back on.
									ui.Text(c, marker).Font(Mono).FontSize(9).LineHeight(mdSize * line / 9).TextColor(k.Muted)
								}
							})
							el := mdInlineText(c, k, t, item, itemFont, 400, false, k.Ink).LineHeight(line).Wrap().MaxWidth(w - indent)
							t.note(el, w-indent, line, false, func() []ui.Span { return mdSpansAt(k, t, item, itemFont, 400, false, k.Ink) })
						})
					}
				})
			case "code":
				ui.Box(c).MaxWidth(w).Padding(8, 10).Background(k.Paper2).Radius(k.R(4)).Clip().Margin(gap, 0, 0, 0).Children(func() {
					el := ui.Text(c, b.Value).Font(Mono).FontSize(t.code).LineHeight(1.45).TextColor(k.Ink).NoWrap()
					t.note(el, 0, 1.45, true, func() []ui.Span { return []ui.Span{{Text: b.Value, Font: Mono, Size: t.code}} })
				})
			case "table":
				mdTable(c, k, t, b, w, gap)
			}
		}
		// A list that ends the reply keeps its last item's .1em under it: the
		// reply is a flex item, so the margin collapses through the list and
		// stops at the reply's edge (styles.css · .ctx-block-reply li).
		if n := len(blocks); n > 0 && blocks[n-1].Type == "list" && len(blocks[n-1].Items) > 0 {
			ui.Box(c).Height(mdSize * 0.1)
		}
	})
}

// mdTable is a reply's table (transcript-paper.css · .md-table): hairline
// rules, the head on the darker cream, its columns sharing the width.
func mdTable(c *ui.Context, k Ink, t mdType, b MdBlock, w, gap float32) {
	cols := len(b.Head)
	if cols == 0 {
		return
	}
	cw := w / float32(cols)
	row := func(cells [][]MdInline, head bool) {
		bg := ui.Transparent
		weight := 400
		if head {
			bg, weight = k.Paper2, 600
		}
		ui.Row(c).Width(w).Background(bg).Children(func() {
			for i, cell := range cells {
				align := ui.Start
				if a := b.Align[i]; a != nil && *a == "center" {
					align = ui.Center
				} else if a != nil && *a == "right" {
					align = ui.End
				}
				mdInlineText(c, k, t, cell, Sans, weight, false, k.Ink).LineHeight(1.4).Wrap().Width(cw).Padding(4, 8).TextAlign(align)
			}
		})
		ui.Box(c).Width(w).Height(1).Background(k.Hair2)
	}
	ui.Column(c).Width(w).Margin(gap, 0, 0, 0).Border(1, k.Hair2).Radius(k.R(6)).Clip().Children(func() {
		row(b.Head, true)
		for _, r := range b.Rows {
			row(r, false)
		}
	})
}
