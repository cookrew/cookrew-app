package app

import (
	"context"
	"math"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// ── TeamSaveBar.tsx: a private save of the workspace's cards as a team ──

type teamSave struct {
	name    string
	ids     []string
	saving  bool
	refused string
}

// openTeamSave saves ids, or the whole workspace when none (RosterPanel's
// edit mode picks a selection; this window has no selection yet).
func (s *Store) openTeamSave(ids []string) {
	if _, ok := s.src.(source.Teams); !ok || s.Workspace == nil {
		return
	}
	s.moreOpen = false
	if len(ids) == 0 {
		for _, n := range s.Workspace.Nodes {
			ids = append(ids, n.ID)
		}
	}
	s.teams.save = &teamSave{ids: ids}
}

func (s *Store) saveTeam(t *teamSave) {
	teams, _ := s.src.(source.Teams)
	name := jsTrim(t.name)
	if teams == nil || t.saving || name == "" {
		return
	}
	t.saving = true
	later(s, time.Minute, func(ctx context.Context) (struct{}, error) { return struct{}{}, teams.TeamSave(ctx, name, t.ids) },
		func(_ struct{}, err error) {
			t.saving = false
			if err != nil {
				t.refused = wordsOf(err)
				return
			}
			if s.teams.save == t {
				s.teams.save = nil
			}
			s.teamToast(tsw("RosterPanel.tsx", "Saved team ") + name + tsw("RosterPanel.tsx", ". New workspace now offers it under FROM TEMPLATE."))
		})
}

// teamToast shows a sentence for five seconds (.roster-toast).
func (s *Store) teamToast(text string) {
	s.teams.toast = text
	time.AfterFunc(5*time.Second, func() {
		s.update(func() {
			if s.teams.toast == text {
				s.teams.toast = ""
			}
		})
	})
}

func (s *Store) teamSaveSheet(c *ui.Context, k Ink, w, h float32) {
	const file = "TeamSaveBar.tsx"
	t := s.teams.save
	cancel := func() { s.teams.save = nil }
	sheetShell(c, k, w, h, 420, "Save team", cancel, func(inner float32) {
		ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
			if sheetInput(c, k, "team-save-name", "Team name", tsw(file, "Team name"), &t.name).AutoFocus().Grow(1).MinWidth(0).Submitted() {
				s.saveTeam(t)
			}
			workspaceSheetButton(c, k, tsw(file, "CANCEL"), false, false, cancel)
			workspaceSheetButton(c, k, tsw(file, "SAVE TEAM"), true, t.saving || jsTrim(t.name) == "", func() { s.saveTeam(t) })
		})
		if t.refused != "" {
			sheetLine(c, k, t.refused, inner, k.Wait)
		}
	})
}

func (s *Store) teamToastView(c *ui.Context, k Ink, w, h float32) {
	toastBG, toastInk, toastEdge := k.Ink, k.Card, ui.Color{}
	if k.machineBar() {
		toastBG, toastInk, toastEdge = k.Card, k.Ink, k.Rule
	}
	ui.Text(c, s.teams.toast).Font(Sans).FontSize(12).TextColor(toastInk).Padding(8, 12).Background(toastBG).Border(1, toastEdge).Radius(k.R(4)).
		Absolute().Bottom(80).Left(max(12, w/2-220)).MaxWidth(440).Wrap().ZIndex(120)
}

// ── TeamGraphThumb.tsx: a team's shape as dots — dark square an agent,
// amber circle a note, framed square a browser — cables dashed between.
// A tap names an element and lights its cables. ──

type graphThumb struct{ hot string }

var thumbs = map[string]*graphThumb{}

func teamGraphThumb(c *ui.Context, k Ink, key string, g source.TeamGraph, w, h float32) ui.Element {
	dots, at := thumbLayout(g, float64(w), float64(h))
	state := thumbs[key]
	if state == nil {
		state = &graphThumb{}
		thumbs[key] = state
	}
	// .team-graph: the paper with its hairline; the svg sits inside the 1px edge.
	return ui.Box(c).Size(w, h).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Key("thumb-" + key).Draw(func(p *ui.Painter, r ui.Rect) {
		r.X, r.Y = r.X+1, r.Y+1
		for _, cable := range g.Cables {
			a, okA := at[cable.A]
			b, okB := at[cable.B]
			if !okA || !okB {
				continue
			}
			col, width := k.InkSoft, float32(1.2)
			if state.hot != "" && (cable.A == state.hot || cable.B == state.hot) {
				col, width = k.SealText, 2 // --amber-deep
			}
			// strokeDasharray="3 3", butt ends, antialiased as the svg draws it.
			line := new(ui.Path).MoveTo(r.X+float32(a[0]), r.Y+float32(a[1])).LineTo(r.X+float32(b[0]), r.Y+float32(b[1])).
				Cap(ui.ButtCap).Dash(0, 3, 3)
			p.StrokePath(line, width, col)
		}
		// The dots as paths: a filled rect here would land on whole pixels, the svg's do not.
		for _, d := range dots {
			size := float32(3.6)
			if state.hot == d.Item.ID {
				size = 4.6
			}
			x, y := r.X+float32(d.X), r.Y+float32(d.Y)
			square := new(ui.Path).MoveTo(x-size, y-size).LineTo(x+size, y-size).LineTo(x+size, y+size).LineTo(x-size, y+size).Close().Join(ui.MiterJoin)
			switch d.Item.Kind {
			case "note":
				disc := new(ui.Path).Circle(x, y, size)
				p.FillPath(disc, k.Gold)
				p.StrokePath(disc, 1.2, k.Ink)
			case "browser":
				p.FillPath(square, k.Card)
				p.StrokePath(square, 1.4, k.Ink)
			default:
				p.FillPath(square, k.Ink)
			}
		}
	}).Children(func() {
		for _, d := range dots {
			id := d.Item.ID
			tapFeel(ui.Box(c).Absolute().Left(float32(d.X)-9).Top(float32(d.Y)-9).Size(20, 20).Label(d.Item.Name).
				OnClick(func() { state.hot = map[bool]string{true: "", false: id}[state.hot == id] }), k.Ink, 0)
			if state.hot == id {
				ui.Text(c, d.Item.Name).Font(Mono).FontSize(9).TextColor(k.Card).Padding(1, 4).Background(k.Ink).Radius(k.R(2)).NoWrap().
					Absolute().Left(float32(math.Max(0, math.Min(float64(w)-60, d.X-30)))).Top(float32(math.Max(0, d.Y-22)))
			}
		}
	})
}

// templateThumb is WorkspaceCreateSheet.tsx's template icon: the team's shape, when it was saved with one.
func templateThumb(c *ui.Context, k Ink, team source.WorkspaceTemplate) {
	if team.Preview != nil && len(team.Preview.Items) > 0 {
		teamGraphThumb(c, k, "template-"+team.Name, *team.Preview, 120, 56)
	}
}
