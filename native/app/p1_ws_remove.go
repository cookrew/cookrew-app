package app

import (
	"fmt"
	"strings"

	"github.com/egoist/mygo/ui"
)

var p1Danger = ui.Hex("#b3261e") // --danger's fallback (workspace-wall.css)

// workspaceRemoveSheet is WorkspaceRemoveSheet.tsx in its .cr-wsw-sheet (P1):
// the ink theme's paper card (the hairline inset, so 13 in; radius 12; the
// lift), 6 apart inside — the 8px muted head, .cr-ws-lines 4 apart, the
// worktree check with the browser's checkbox, a refusal in --danger, and
// .cr-ws-new-foot: CANCEL on the hairline, REMOVE in --danger taking the rest.
func (s *Store) workspaceRemoveSheet(c *ui.Context, k Ink, w, h float32) {
	wall, r := s.wall, s.wall.remove
	cancel := func() {
		if !r.busy {
			wall.remove = nil
		}
	}
	if c.Shortcut(0, ui.KeyEscape) {
		cancel()
		if wall.remove == nil {
			return
		}
	}
	width := min(float32(360), w-32)
	inner := width - 26
	ui.Box(c).Absolute().Top(0).Left(0).Size(w, h).ZIndex(105).Background(ui.RGB(16, 13, 8).Alpha(.55)).OnClick(cancel).Children(func() {
		ui.Column(c).Width(width).MaxHeight(h-32).Padding(13).Gap(6).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Radius(k.R(12)).
			Shadow(0, 1, 2, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.06))).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.1))).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Label("Remove workspace").Children(func() {
			title := "Remove workspace?"
			if r.plan != nil {
				title = fmt.Sprintf("Remove \"%s\"?", r.plan.Name)
			}
			// .cr-ws-new-head: the pixel face at 8, .12em, muted, 2/4 in; the words keep their case.
			ui.Box(c).Width(inner).Height(14).Padding(0, 2, 4, 2).Children(func() {
				ui.Text(c, title).Font(Mono).FontSize(8).LetterSpacing(.96).TextColor(k.Muted).SingleLine().Width(inner - 4)
			})
			line := func(text string, col ui.Color, w float32) {
				p1SpaceWrapped(c, text, col, w)
			}
			if r.plan == nil {
				if r.problem == "" {
					line("Looking at what is in it…", k.Ink, inner)
				}
			} else {
				ui.Column(c).Width(inner).Gap(4).Children(func() {
					for _, l := range append(removeLines(*r.plan, false, r.worktree), "This cannot be undone.") {
						line(l, k.Ink, inner)
					}
				})
				offer := false
				for _, f := range r.plan.Forks {
					offer = offer || f.Removable
				}
				if offer {
					const words = "Also remove the worktree and branch. They hold nothing that is not kept elsewhere."
					tapFeel(ui.Row(c).Width(inner).Gap(8).AlignItems(ui.Start).Label("Also remove the worktree and branch").OnClick(func() { r.worktree = !r.worktree }), k.Ink, 0).Children(func() {
						ui.Box(c).Margin(-1, 0, 0, 0).Children(func() { p1Checkbox(c, k, r.worktree, false) })
						line(words, k.Ink, inner-21)
					})
				}
			}
			if r.problem != "" {
				line(r.problem, k.legible(p1Danger), inner)
			}
			ui.Row(c).Width(inner).Height(26).Gap(6).Children(func() {
				off := r.busy || r.plan == nil
				foot := func(label string, danger, disabled bool, do func()) ui.Element {
					bg, fg, edge := ui.Color{}, k.Muted, k.Hair2
					if danger {
						bg, fg, edge = p1Danger, ui.RGB(255, 255, 255), p1Danger
						if disabled { // .cr-ws-create:disabled { opacity .4; filter: saturate(.4) }
							bg, fg, edge = p7Saturate(bg, .4), p7Saturate(fg, .4), p7Saturate(edge, .4)
						}
					}
					b := tapFeel(ui.Box(c).Height(26).Padding(0, 10).Radius(k.R(3)).Background(bg).InsetShadow(0, 0, 0, 1, edge).AlignItems(ui.Center).Justify(ui.Center).
						Label(label).Disabled(disabled).DimDisabled(false).OnClick(do), k.Ink, k.R(3)).Children(func() {
						ui.Text(c, Caps(label)).Font(Mono).FontSize(9).LetterSpacing(.72).TextColor(fg).SingleLine()
					})
					if disabled && danger {
						b.Opacity(.4)
					}
					return b
				}
				foot("Cancel", false, r.busy, cancel)
				label := "Remove"
				if r.busy {
					label = "Removing…"
				}
				foot(label, true, off, func() { s.confirmRemoveWorkspace(wall, r) }).Grow(1).MinWidth(0)
			})
		})
	})
}

// p1SpaceWrapped sets text at 12/1.4 in the body face, broken only at spaces as
// Chrome breaks these lines: a path's slash is not a place to break (UAX 14),
// which MyGo's wrap takes it for. A word wider than the line still breaks
// (overflow-wrap: anywhere).
func p1SpaceWrapped(c *ui.Context, text string, col ui.Color, w float32) {
	span := func(t string) float32 {
		x, _ := c.MeasureText(0, ui.Span{Text: t, Font: Sans, Size: 12})
		return x
	}
	var lines []string
	cur := ""
	for _, word := range strings.Fields(text) {
		next := word
		if cur != "" {
			next = cur + " " + word
		}
		if cur != "" && span(next) > w {
			lines, cur = append(lines, cur), word
			continue
		}
		cur = next
	}
	if cur != "" {
		lines = append(lines, cur)
	}
	// One block, the breaks as newlines, so the lines keep Chrome's 16.8 apart;
	// the first on Chrome's baseline (p1TextLift: 12/16.8 is one row low in MyGo).
	p1BodyLift(ui.Text(c, strings.Join(lines, "\n")).Label(text).Font(Sans).FontSize(12).LineHeight(1.4).TextColor(col).Wrap().Width(w), 12, 16.8)
}
