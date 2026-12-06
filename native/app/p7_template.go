package app

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// New workspace · FROM TEMPLATE as NewSheet.tsx draws its sources for
// WorkspaceCreateSheet.tsx: two columns of cards, each its icon (a saved
// team's shape, TeamGraphThumb, when it has one), its name and its meta; the
// chosen one amber with the deep amber's double edge.

// p7TemplateLabel is workspace-wall-actions.ts · templateLabel: "3 agents · Sep 20".
func p7TemplateLabel(team source.WorkspaceTemplate) string {
	when := time.UnixMilli(int64(team.SavedAt)).Local().Format("Jan 2")
	plural := "s"
	if team.TerminalCount == 1 {
		plural = ""
	}
	return fmt.Sprintf("%d agent%s · %s", team.TerminalCount, plural, when)
}

// p7SheetFootButton is NewSheet's .cr-ws-cancel / .cr-ws-create in the ink:
// 36 high, 9px caps; cancel on the hairline, create gold on the rule.
func p7SheetFootButton(c *ui.Context, k Ink, label string, primary, disabled bool, click func()) ui.Element {
	bg, fg, edge := ui.Color{}, k.Muted, k.Hair2
	if primary {
		bg, fg, edge = k.Gold, k.Ink, k.Rule
		if disabled { // workspace-wall.css · .cr-ws-create:disabled { filter: saturate(0.4) }
			bg, fg, edge = p7Saturate(bg, .4), p7Saturate(fg, .4), p7Saturate(edge, .4)
		}
	}
	b := ui.Box(c).Height(36).Padding(0, 11).Radius(k.R(3)).Background(bg).InsetShadow(0, 0, 0, 1, edge).AlignItems(ui.Center).Justify(ui.Center).
		Label(label).Disabled(disabled).DimDisabled(false).OnClick(click).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(9).LetterSpacing(.72).TextColor(fg).SingleLine()
	})
	if disabled && primary {
		b.Opacity(.55)
	}
	return b
}

// p7Saturate is CSS saturate(s) on one colour (Filter Effects' feColorMatrix saturate).
func p7Saturate(col ui.Color, s float64) ui.Color {
	r, g, b := float64(col.R), float64(col.G), float64(col.B)
	ch := func(v float64) uint8 { return uint8(max(0, min(255, v+.5))) }
	return ui.Color{
		R: ch((.213+.787*s)*r + (.715-.715*s)*g + (.072-.072*s)*b),
		G: ch((.213-.213*s)*r + (.715+.285*s)*g + (.072-.072*s)*b),
		B: ch((.213-.213*s)*r + (.715-.715*s)*g + (.072+.928*s)*b),
		A: col.A,
	}
}

// p7TemplateGrid is the sheet's .cr-ws-template, w wide; at most 240 tall, then it scrolls.
func (s *Store) p7TemplateGrid(c *ui.Context, k Ink, f *workspaceCreate, w float32) {
	type card struct {
		id, name, meta string
		team           *source.WorkspaceTemplate
	}
	cards := []card{{id: "", name: "Empty workspace", meta: "Start with an empty canvas"}}
	for i := range f.templates {
		t := &f.templates[i]
		cards = append(cards, card{id: t.Name, name: t.Name, meta: p7TemplateLabel(*t), team: t})
	}
	cell := (w - 6) / 2
	draw := func(cd card) {
		on := f.team == cd.id
		bg, edge := k.Paper, float32(1)
		col := k.Hair2
		if on {
			bg, edge, col = k.GoldSoft, 2, k.SealText
		}
		ui.Column(c).Width(cell).Padding(9).Gap(4).Radius(k.R(5)).Background(bg).InsetShadow(0, 0, 0, edge, col).
			Label(cd.name).Disabled(f.busy).OnClick(func() {
			f.team = cd.id
			if cd.id != "" && strings.TrimSpace(f.name) == "" {
				f.name = cd.id
				s.checkNewWorkspace(f)
			}
		}).Children(func() {
			switch {
			case cd.team != nil && cd.team.Preview != nil && len(cd.team.Preview.Items) > 0:
				templateThumb(c, k, *cd.team)
			case cd.team != nil:
				k.CrGlyph(c, "fork", k.Ink, 16)
			default:
				k.CrGlyph(c, "canvas", k.Ink, 16)
			}
			ui.Text(c, cd.name).Font(Mono).FontSize(12).LineHeight(1.33).TextColor(k.Ink).Wrap().Width(cell - 18)
			// 13px lines, as the CSS's normal height for 10px mono; the text here would take 13.2.
			mw, _ := c.MeasureText(0, ui.Span{Text: cd.meta, Font: Mono, Size: 10})
			lines := max(1, float32(math.Ceil(float64(mw/(cell-18)))))
			ui.Text(c, cd.meta).Font(Mono).FontSize(10).LineHeight(1.3).TextColor(k.Muted).Wrap().Width(cell - 18).Height(13 * lines)
		})
	}
	ui.Scroll(c).Width(w).MaxHeight(240).Key("new-templates").Children(func() {
		ui.Column(c).Width(w).Gap(6).Children(func() {
			ui.Text(c, "FROM TEMPLATE").Font(Mono).FontSize(9).LetterSpacing(.9).TextColor(k.Muted).Height(12)
			for i := 0; i < len(cards); i += 2 {
				ui.Row(c).Width(w).Gap(6).AlignItems(ui.Stretch).Children(func() {
					draw(cards[i])
					if i+1 < len(cards) {
						draw(cards[i+1])
					}
				})
			}
		})
	})
}
