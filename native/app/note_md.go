package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// A note is drawn as its full view reads it (note-markdown.ts, marked's GFM:
// headings, paragraphs, lists with their task boxes, code) at 14.5 on 1.6, as
// .zv-fullview .note-body sets it.

const (
	noteSize = 14.5
	noteLine = 1.6
)

// taskOf reads a GFM task item: "[ ] x" or "[x] x".
func taskOf(item []MdInline) (task, done bool, rest []MdInline) {
	if len(item) == 0 || item[0].Type != "text" {
		return false, false, item
	}
	v := item[0].Value
	for _, p := range []struct {
		mark string
		done bool
	}{{"[ ] ", false}, {"[x] ", true}, {"[X] ", true}} {
		if strings.HasPrefix(v, p.mark) {
			first := MdInline{Type: "text", Value: v[len(p.mark):]}
			return true, p.done, append([]MdInline{first}, item[1:]...)
		}
	}
	return false, false, item
}

// noteSpans are a note's inline words in face at size; its inline code keeps
// mdSpans' Mono at the code size (the words are the spans mdSpans set at mdSize,
// so a skin whose face is a mono does not grow its code).
func noteSpans(k Ink, nodes []MdInline, face string, size float32, weight int) []ui.Span {
	spans := mdSpans(k, nodes, face, weight, false, k.Ink)
	out := make([]ui.Span, len(spans))
	for i, s := range spans {
		if s.Font == face && s.Size == mdSize {
			s.Size = size
		}
		out[i] = s
	}
	return out
}

// noteInlineText is a note's inline words as one RichText: noteSpans, or, when a
// link is among them, elements inside the paragraph so [label](url) opens
// (noteSpans' sizes kept: the words at size, code at the desk code size).
func noteInlineText(c *ui.Context, k Ink, nodes []MdInline, face string, size float32, weight int) ui.Element {
	if !hasLink(nodes) {
		return ui.RichText(c, noteSpans(k, nodes, face, size, weight)...)
	}
	return ui.RichText(c).Children(func() { mdInlineIn(c, k, mdType{size: size, code: deskType.code}, nodes, face, weight, false, k.Ink) })
}

// NoteMarkdown draws a note's full view in the skin's face: .zv-fullview
// .note-body is set in --fv-serif, which a skin's look makes its display face
// (Glass's mono, POI's Plex Sans); k.face() keeps the serif for a skin without one.
func NoteMarkdown(c *ui.Context, k Ink, src string, w float32) {
	noteMarkdownIn(c, k, src, w, k.face())
}

// SerifNoteMarkdown draws a note on an artifact's white page: an iframe outside
// the skin, so the serif whatever the skin (as SerifMarkdown for a .md file).
func SerifNoteMarkdown(c *ui.Context, k Ink, src string, w float32) {
	noteMarkdownIn(c, k, src, w, Serif)
}

func noteMarkdownIn(c *ui.Context, k Ink, src string, w float32, face string) {
	blocks := ParseMarkdown(src)
	if len(blocks) == 0 {
		ui.Text(c, "Empty note.").Font(face).FontSize(noteSize).Italic().TextColor(k.Muted)
		return
	}
	// styles.css · .note-body: h1–h3 1.15em with .4em/.25em margins, p .3em,
	// lists the browser's 1em; siblings' margins collapse (the larger), and the
	// first keeps its top, the body being a padded scroller.
	ui.Column(c).Width(w).Children(func() {
		prevBottom := float32(0)
		for i, b := range blocks {
			var mt, mb float32
			switch b.Type {
			case "heading":
				mt, mb = 0.4*noteSize*1.15, 0.25*noteSize*1.15
			case "paragraph":
				mt, mb = 0.3*noteSize, 0.3*noteSize
			case "list":
				mt, mb = noteSize, noteSize
			default:
				mt, mb = noteSize, noteSize
			}
			top := mt - 1 // the serif sits a pixel lower in MyGo: the whole body one up
			if i > 0 {
				top = max(mt, prevBottom) // MyGo stacks; the collapsed margin goes on top
			}
			prevBottom = mb
			switch b.Type {
			case "heading":
				size := map[int]float32{1: 1.15, 2: 1.1, 3: 1.05}[b.Level]
				if size == 0 {
					size = 1
				}
				noteInlineText(c, k, b.Children, face, noteSize*size, 700).LineHeight(1.6).Wrap().Width(w).Margin(top, 0, 0, 0).Translate(0, -3) // the tall 1.6 line puts MyGo's serif 3 lower than Chrome's
			case "paragraph":
				noteInlineText(c, k, b.Children, face, noteSize, 400).LineHeight(noteLine).Wrap().Width(w).Margin(top, 0, 0, 0)
			case "list":
				ui.Column(c).Width(w).Margin(top, 0, 0, 0).Children(func() {
					for n, item := range b.Items {
						task, done, rest := taskOf(item)
						ui.Row(c).Width(w).AlignItems(ui.Start).Children(func() {
							marker := "•"
							if b.Ordered {
								marker = itoa(n+1) + "."
							}
							ui.Text(c, marker).Font(face).FontSize(noteSize).LineHeight(noteLine).TextColor(k.Ink).Width(40).TextAlign(ui.End).Padding(0, 10, 0, 0) // the disc outside, where Chrome hangs it
							if task {
								p1NoteTaskBox(c, k, done)
							}
							noteInlineText(c, k, rest, face, noteSize, 400).LineHeight(noteLine).Wrap().Width(w - 65)
						})
					}
				})
			case "code":
				ui.Box(c).Width(w).Padding(8, 10).Background(k.Paper2).Radius(k.R(4)).Clip().Margin(top, 0, 0, 0).Children(func() {
					ui.Text(c, b.Value).Font(Mono).FontSize(12.5).LineHeight(1.45).TextColor(k.Ink).NoWrap()
				})
			case "table":
				mdTable(c, k, deskType, b, w, top)
			}
		}
	})
}

var p1TaskTick, _ = ui.ParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 13 13" width="13" height="13"><path d="M3.2 6.8l2.3 2.3 4.4-4.6" fill="none" stroke="#ececeb" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`))

// p1NoteTaskBox is marked's task box as Chrome draws it: a disabled checkbox,
// 13px with its 3/3/3/4 margin — filled #d0d0cd with a pale tick when done,
// a #d0cfcd hairline on #f7f6f3 when not.
func p1NoteTaskBox(c *ui.Context, k Ink, done bool) {
	b := ui.Box(c).Size(13, 13).Radius(k.R(2)).Margin(3, 7, 0, 4) // 3 of margin and the space after it
	if done {
		b.Background(ui.RGB(208, 208, 205)).Children(func() { ui.Image(c, p1TaskTick).Size(13, 13) })
	} else {
		b.Background(ui.RGB(247, 246, 243)).Border(1, ui.RGB(208, 207, 205))
	}
}
