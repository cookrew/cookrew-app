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
	ui.Text(c, s.teams.toast).Font(Sans).FontSize(12).TextColor(k.Card).Padding(8, 12).Background(k.Ink).Radius(4).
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
	return ui.Box(c).Size(w, h).Key("thumb-" + key).Draw(func(p *ui.Painter, r ui.Rect) {
		for _, cable := range g.Cables {
			a, okA := at[cable.A]
			b, okB := at[cable.B]
			if !okA || !okB {
				continue
			}
			col, width := k.InkSoft, float32(1.2)
			if state.hot != "" && (cable.A == state.hot || cable.B == state.hot) {
				col, width = k.Gold, 2
			}
			dashed(p, r.X+float32(a[0]), r.Y+float32(a[1]), r.X+float32(b[0]), r.Y+float32(b[1]), width, col)
		}
		for _, d := range dots {
			size := float32(3.6)
			if state.hot == d.Item.ID {
				size = 4.6
			}
			box := ui.Rect{X: r.X + float32(d.X) - size, Y: r.Y + float32(d.Y) - size, W: size * 2, H: size * 2}
			switch d.Item.Kind {
			case "note":
				p.Fill(box, k.Gold, size)
				p.Stroke(box, k.Ink, size, 1.2)
			case "browser":
				p.Fill(box, k.Card, 0)
				p.Stroke(box, k.Ink, 0, 1.4)
			default:
				p.Fill(box, k.Ink, 0)
			}
		}
	}).Children(func() {
		for _, d := range dots {
			id := d.Item.ID
			ui.Box(c).Absolute().Left(float32(d.X)-10).Top(float32(d.Y)-10).Size(20, 20).Label(d.Item.Name).
				OnClick(func() { state.hot = map[bool]string{true: "", false: id}[state.hot == id] })
			if state.hot == id {
				ui.Text(c, d.Item.Name).Font(Mono).FontSize(9).TextColor(k.Card).Padding(1, 4).Background(k.Ink).Radius(2).NoWrap().
					Absolute().Left(float32(math.Max(0, math.Min(float64(w)-60, d.X-30)))).Top(float32(math.Max(0, d.Y-22)))
			}
		}
	})
}

// dashed is strokeDasharray="3 3".
func dashed(p *ui.Painter, x0, y0, x1, y1, width float32, col ui.Color) {
	length := float32(math.Hypot(float64(x1-x0), float64(y1-y0)))
	if length == 0 {
		return
	}
	dx, dy := (x1-x0)/length, (y1-y0)/length
	for t := float32(0); t < length; t += 6 {
		e := min(t+3, length)
		p.Line(x0+dx*t, y0+dy*t, x0+dx*e, y0+dy*e, width, col)
	}
}

// templateThumb is WorkspaceCreateSheet.tsx's template icon: the team's shape, when it was saved with one.
func templateThumb(c *ui.Context, k Ink, team source.WorkspaceTemplate) {
	if team.Preview != nil && len(team.Preview.Items) > 0 {
		teamGraphThumb(c, k, "template-"+team.Name, *team.Preview, 120, 56)
	}
}
