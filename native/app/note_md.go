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
		ui.Text(c, "Empty note.").Font(Serif).FontSize(noteSize).Italic().TextColor(k.Muted)
		return
	}
	ui.Column(c).Width(w).Children(func() {
		for i, b := range blocks {
			top := float32(noteSize)
			if i == 0 {
				top = 0
			}
			switch b.Type {
			case "heading":
				size := map[int]float32{1: 1.15, 2: 1.1, 3: 1.05}[b.Level]
				if size == 0 {
					size = 1
				}
				ui.RichText(c, noteSpans(k, b.Children, noteSize*size, 700)...).LineHeight(1.6).Wrap().Width(w).Margin(top*0.67, 0, 0, 0)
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
							ui.Text(c, marker).Font(Serif).FontSize(noteSize).LineHeight(noteLine).TextColor(k.Ink).Width(40).TextAlign(ui.End).Padding(0, 14, 0, 0)
							if task {
								ui.Box(c).Size(13, 13).Radius(2.5).Border(1, k.Rule).Background(k.Card).Margin(5, 8, 0, 4).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
									if done {
										ui.Text(c, "✓").Font(Mono).FontSize(10).FontWeight(700).TextColor(k.Muted)
									}
								})
							}
							ui.RichText(c, noteSpans(k, rest, noteSize, 400)...).LineHeight(noteLine).Wrap().Width(w - 65)
						})
					}
				})
			case "code":
				ui.Box(c).Width(w).Padding(8, 10).Background(k.Paper2).Radius(4).Clip().Margin(top, 0, 0, 0).Children(func() {
					ui.Text(c, b.Value).Font(Mono).FontSize(12.5).LineHeight(1.45).TextColor(k.Ink).NoWrap()
				})
			case "table":
				mdTable(c, k, b, w, top)
			}
		}
	})
}
