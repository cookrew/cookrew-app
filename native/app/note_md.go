package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// NoteMarkdown draws a note as its full view reads it (note-markdown.ts,
// marked's GFM: headings, paragraphs, lists with their task boxes, code):
// the serif at 14.5 on 1.6, as .note-body sets it.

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

func noteSpans(k Ink, nodes []MdInline, size float32, weight int) []ui.Span {
	spans := mdSpans(k, nodes, Serif, weight, false, k.Ink)
	for i := range spans {
		if spans[i].Font == Serif {
			spans[i].Size = size
		}
	}
	return spans
}

func NoteMarkdown(c *ui.Context, k Ink, src string, w float32) {
	blocks := ParseMarkdown(src)
	if len(blocks) == 0 {
		ui.Text(c, "Empty note.").Font(k.face()).FontSize(noteSize).Italic().TextColor(k.Muted)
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
				ui.RichText(c, noteSpans(k, b.Children, noteSize*size, 700)...).LineHeight(1.6).Wrap().Width(w).Margin(top, 0, 0, 0).Translate(0, -3) // the tall 1.6 line puts MyGo's serif 3 lower than Chrome's
			case "paragraph":
				ui.RichText(c, noteSpans(k, b.Children, noteSize, 400)...).LineHeight(noteLine).Wrap().Width(w).Margin(top, 0, 0, 0)
			case "list":
				ui.Column(c).Width(w).Margin(top, 0, 0, 0).Children(func() {
					for n, item := range b.Items {
						task, done, rest := taskOf(item)
						ui.Row(c).Width(w).AlignItems(ui.Start).Children(func() {
							marker := "•"
							if b.Ordered {
								marker = itoa(n+1) + "."
							}
							ui.Text(c, marker).Font(k.face()).FontSize(noteSize).LineHeight(noteLine).TextColor(k.Ink).Width(40).TextAlign(ui.End).Padding(0, 10, 0, 0) // the disc outside, where Chrome hangs it
							if task {
								p1NoteTaskBox(c, k, done)
							}
							ui.RichText(c, noteSpans(k, rest, noteSize, 400)...).LineHeight(noteLine).Wrap().Width(w - 65)
						})
					}
				})
			case "code":
				ui.Box(c).Width(w).Padding(8, 10).Background(k.Paper2).Radius(k.R(4)).Clip().Margin(top, 0, 0, 0).Children(func() {
					ui.Text(c, b.Value).Font(Mono).FontSize(12.5).LineHeight(1.45).TextColor(k.Ink).NoWrap()
				})
			case "table":
				mdTable(c, k, b, w, top)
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
