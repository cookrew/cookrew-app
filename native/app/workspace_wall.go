package app

import (
	"context"
	"encoding/base64"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type workspaceWall struct {
	pick   int
	ids    []string
	shots  map[string]ui.ImageSource
	edit   *workspaceEdit
	remove *workspaceRemove
	cancel context.CancelFunc
}

type workspaceEdit struct {
	original   WorkspaceMeta
	name, icon string
	busy       bool
	problem    string
}

func (s *Store) openWorkspaceWall() {
	if s.wall != nil || s.src == nil || len(s.List.Workspaces) == 0 {
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	wall := &workspaceWall{cancel: cancel}
	if s.List.ActiveID != "" {
		wall.ids = append(wall.ids, s.List.ActiveID)
	}
	for _, ws := range s.List.Workspaces {
		if ws.ID != s.List.ActiveID {
			wall.ids = append(wall.ids, ws.ID)
		}
	}
	wall.ids = append(wall.ids, "") // the new-workspace monitor goes last
	s.moreOpen, s.wall = false, wall
	if backend, ok := s.src.(source.WorkspaceWall); ok {
		go func() {
			request, stop := context.WithTimeout(ctx, 10*time.Second)
			defer stop()
			shots, err := backend.WorkspaceShots(request)
			if err != nil {
				return
			}
			images := make(map[string]ui.ImageSource)
			for id, shot := range shots {
				prefix, data, ok := strings.Cut(shot.Src, ",")
				if !ok || !strings.HasPrefix(prefix, "data:image/") || !strings.HasSuffix(prefix, ";base64") {
					continue
				}
				bytes, err := base64.StdEncoding.DecodeString(data)
				if err != nil {
					continue
				}
				if image, err := ui.DecodeImage(bytes); err == nil {
					images[id] = image
				}
			}
			s.update(func() {
				if s.wall == wall {
					wall.shots = images
				}
			})
		}()
	}
}

func (s *Store) closeWorkspaceWall() {
	if s.wall != nil {
		s.wall.cancel()
		s.wall = nil
	}
}

func (s *Store) wallWorkspace(id string) WorkspaceMeta {
	for _, ws := range s.List.Workspaces {
		if ws.ID == id {
			return ws
		}
	}
	return WorkspaceMeta{}
}

func (s *Store) enterWallWorkspace(wall *workspaceWall) {
	id := wall.ids[wall.pick]
	if id == "" {
		s.startWorkspaceCreate()
		return
	}
	if s.wallWorkspace(id).ID == "" {
		return
	}
	s.closeWorkspaceWall()
	if id != s.List.ActiveID {
		s.openCrew(id)
	}
}

func (s *Store) workspaceWallView(c *ui.Context, k Ink, w, h float32) {
	wall := s.wall
	if s.creating == nil && wall.edit == nil && wall.remove == nil {
		switch {
		case c.Shortcut(0, ui.KeyEscape):
			s.closeWorkspaceWall()
			return
		case c.Shortcut(0, ui.KeyLeft):
			wall.pick = max(0, wall.pick-1)
		case c.Shortcut(0, ui.KeyRight):
			wall.pick = min(len(wall.ids)-1, wall.pick+1)
		case c.Shortcut(0, ui.KeyEnter):
			s.enterWallWorkspace(wall)
			if s.wall == nil {
				return
			}
		}
	}
	screenW, screenH, step, stepBack, depth, recede, perspective := float32(430), float32(270), float32(300), float32(150), float32(150), float32(110), float32(1500)
	if w < 520 {
		screenW, screenH, step, stepBack, depth, recede, perspective = 196, 124, 136, 66, 86, 62, 900
		if h > w {
			screenW, screenH, step, stepBack, depth, recede = w*.62, w*.62*.62, w*.42, w*.18, 90, 60
		}
	} else if w < 760 {
		screenW, screenH, step, stepBack, depth, recede = 300, 188, 212, 106, 120, 88
	}
	ui.Box(c).Absolute().Top(HeaderH).Left(0).Size(w, h-HeaderH).ZIndex(101).Clip().
		RadialGradient(ui.RadialGradient{Center: ui.Point{X: .5, Y: .42}, Stops: []ui.GradientStop{
			{At: 0, Color: ui.RGB(16, 13, 8).Alpha(.88)}, {At: .66, Color: ui.RGB(16, 13, 8).Alpha(.965)}, {At: 1, Color: ui.RGB(16, 13, 8).Alpha(.99)},
		}}).OnClick(func() {}).Children(func() {
		centerY := (h - HeaderH) * .43
		for index := max(0, wall.pick-3); index <= min(len(wall.ids)-1, wall.pick+3); index++ {
			id := wall.ids[index]
			ws := s.wallWorkspace(id)
			newScreen := id == ""
			if newScreen {
				ws.Name = "New workspace"
			} else if ws.ID == "" {
				continue
			}
			selected := index == wall.pick
			delta := index - wall.pick
			distance := float32(math.Abs(float64(delta)))
			scale, offset := float32(1), float32(0)
			if !selected {
				scale = .94 * perspective / (perspective + depth + (distance-1)*recede)
				offset = (step + stepBack*(distance-1)) * perspective / (perspective + depth + (distance-1)*recede)
				if delta < 0 {
					offset = -offset
				}
			}
			width, height := screenW*scale, screenH*scale
			if !selected {
				width *= .83
			}
			border := ui.RGB(58, 53, 41)
			if selected {
				border = k.Gold
			}
			ui.Box(c).Absolute().Left(w/2+offset-width/2).Top(centerY-height/2).Size(width, height).ZIndex(50-int(distance)).
				Background(ui.RGB(13, 11, 7)).Radius(6).Border(2, border).Padding(6).Shadow(0, 26, 60, 0, ui.RGB(0, 0, 0).Alpha(.62)).
				Label(ws.Name).OnClick(func() {
				if selected {
					s.enterWallWorkspace(wall)
				} else {
					wall.pick = index
				}
			}).Children(func() {
				ui.Column(c).Fill().Radius(2).Clip().Background(ui.RGB(23, 21, 15)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
					if shot := wall.shots[id]; shot != nil {
						ui.Image(c, shot).Fill().Fit(ui.Cover)
						return
					}
					if id != "" && id == s.List.ActiveID && s.drawWorkspaceMap(c, k) {
						return
					}
					label := "NO SNAPSHOT YET"
					if newScreen {
						ui.Text(c, "+").Font(Mono).FontSize(26).FontWeight(700).TextColor(k.Gold)
						label = "NEW WORKSPACE"
					}
					ui.Text(c, label).Font(Mono).FontSize(9).LetterSpacing(1.2).FontWeight(700).TextColor(ui.RGB(136, 128, 110))
				})
				if !selected {
					ui.Box(c).Absolute().Top(0).Left(0).Fill().Radius(6).Background(ui.RGB(0, 0, 0).Alpha(min(distance*.12, .42)))
				}
			})
			if selected {
				ui.Column(c).Absolute().Left(12).Right(12).Top(centerY + height/2 + 13).AlignItems(ui.Center).Gap(2).Children(func() {
					ui.Text(c, strings.TrimSpace(ws.Icon+" "+Caps(ws.Name))).Font(Mono).FontSize(12).FontWeight(700).LetterSpacing(1.3).TextColor(ui.RGB(251, 248, 241)).SingleLine()
					dir := ws.Dir
					if id != "" && id == s.List.ActiveID {
						dir = strings.TrimSpace(dir + " · here now")
					}
					ui.Text(c, dir).Font(Mono).FontSize(11).TextColor(ui.RGB(164, 155, 134)).SingleLine()
				})
			}
		}
		ui.Row(c).Absolute().Left(8).Right(8).Bottom(42).Justify(ui.Center).Gap(8).Children(func() {
			id := wall.ids[wall.pick]
			if id == "" {
				wallButton(c, k, "New workspace…", true, func() { s.startWorkspaceCreate() })
				return
			}
			label := "Open"
			if id == s.List.ActiveID {
				label = "Back"
			}
			wallButton(c, k, label, true, func() { s.enterWallWorkspace(wall) })
			wallButton(c, k, "New workspace…", false, func() { s.startWorkspaceCreate() })
			wallButton(c, k, "Directories", false, func() { s.openWorkspaceDirectories(id) })
			wallButton(c, k, "Rename…", false, func() {
				ws := s.wallWorkspace(id)
				if ws.ID != "" {
					wall.edit = &workspaceEdit{original: ws, name: ws.Name, icon: ws.Icon}
				}
			})
			if len(s.List.Workspaces) > 1 {
				wallButton(c, k, "Remove…", false, func() { s.askRemoveWorkspace(wall, id) })
			} else {
				ui.Text(c, "The last workspace stays.").Font(Mono).FontSize(11).TextColor(ui.RGB(255, 255, 255).Alpha(.7)).AlignSelf(ui.Center)
			}
		})
		ui.Text(c, "← → PICK · ENTER OPEN · ESC CANCEL").Absolute().Left(8).Right(8).Bottom(14).TextAlign(ui.Center).Font(Mono).FontSize(9).
			LetterSpacing(1).TextColor(ui.RGB(141, 132, 113))
	})
}

func wallButton(c *ui.Context, k Ink, label string, primary bool, click func()) {
	bg, fg := ui.RGB(255, 255, 255).Alpha(.06), ui.RGB(216, 208, 188)
	if primary {
		bg, fg = k.Gold, k.OnGold
	}
	ui.Box(c).Height(30).Padding(0, 12).Radius(3).Border(1, ui.RGB(92, 86, 70)).Background(bg).AlignItems(ui.Center).Justify(ui.Center).
		Label(label).OnClick(click).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(9).FontWeight(700).LetterSpacing(.9).TextColor(fg).NoWrap()
	})
}

func (s *Store) drawWorkspaceMap(c *ui.Context, k Ink) bool {
	if s.Workspace == nil || len(s.Workspace.Nodes) == 0 {
		return false
	}
	cards := s.Workspace.Nodes
	ui.Box(c).Fill().Background(k.Paper).Draw(func(p *ui.Painter, r ui.Rect) {
		left, top, right, bottom := float32(math.MaxFloat32), float32(math.MaxFloat32), float32(-math.MaxFloat32), float32(-math.MaxFloat32)
		for _, card := range cards {
			left, top = min(left, card.Position.X), min(top, card.Position.Y)
			right, bottom = max(right, card.Position.X+max(1, card.Size.Width)), max(bottom, card.Position.Y+max(1, card.Size.Height))
		}
		scale := min(r.W*.86/(right-left), r.H*.86/(bottom-top))
		x, y := r.X+(r.W-(right-left)*scale)/2, r.Y+(r.H-(bottom-top)*scale)/2
		for _, card := range cards {
			fill := k.Card
			switch card.Kind {
			case "terminal":
				fill = k.Ink
			case "note":
				fill = k.Note
			}
			box := ui.Rect{X: x + (card.Position.X-left)*scale, Y: y + (card.Position.Y-top)*scale, W: max(1, card.Size.Width) * scale, H: max(1, card.Size.Height) * scale}
			p.Fill(box, fill, 2)
			p.Stroke(box, k.Rule, 2, 1)
		}
	})
	return true
}

var workspaceIcons = []string{"🗂", "🚀", "🧪", "🛠", "📚", "🎨", "🌱", "🔒", "⭐", "🐛", "🎮", "🏠"}

func (s *Store) workspaceEditSheet(c *ui.Context, k Ink, w, h float32) {
	wall, edit := s.wall, s.wall.edit
	cancel := func() {
		if !edit.busy {
			wall.edit = nil
		}
	}
	if c.Shortcut(0, ui.KeyEscape) {
		cancel()
		if wall.edit == nil {
			return
		}
	}
	width := min(float32(360), w-32)
	ui.Box(c).Absolute().Top(0).Left(0).Size(w, h).ZIndex(105).Background(ui.RGB(16, 13, 8).Alpha(.55)).OnClick(cancel).Children(func() {
		ui.Column(c).Width(width).Padding(14).Gap(8).Background(k.Card).Border(2, k.Rule).Radius(4).Shadow(4, 4, 0, 0, k.Shadow).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Children(func() {
			ui.Text(c, "RENAME WORKSPACE").Font(Mono).FontSize(9).LetterSpacing(1).TextColor(k.Muted)
			name := ui.TextInputBase(c.Key("workspace-edit-name"), &edit.name).Label("Workspace name").FillWidth().Height(34).Padding(0, 8).
				Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Rule).Radius(3).AutoFocus().Disabled(edit.busy)
			if name.Changed() {
				edit.problem = ""
			}
			icons := workspaceIcons
			if edit.original.Icon != "" && !slices.Contains(icons, edit.original.Icon) {
				icons = append([]string{edit.original.Icon}, icons...)
			}
			columns := max(1, int((width-24)/36))
			for start := 0; start < len(icons); start += columns {
				ui.Row(c).Gap(4).Children(func() {
					for _, icon := range icons[start:min(start+columns, len(icons))] {
						border := k.Rule
						if edit.icon == icon {
							border = k.Gold
						}
						ui.Box(c).Size(32, 32).Radius(3).Border(1, border).Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).
							Label("Icon " + icon).Disabled(edit.busy).OnClick(func() { edit.icon = icon }).Children(func() { ui.Text(c, icon).FontSize(16) })
					}
				})
			}
			if edit.problem != "" {
				ui.Text(c, edit.problem).Font(Sans).FontSize(12).TextColor(k.Wait).Wrap().Width(width - 28)
			}
			save := func() { s.saveWorkspaceEdit(wall, edit) }
			ui.Row(c).FillWidth().Gap(6).Children(func() {
				workspaceSheetButton(c, k, "Cancel", false, edit.busy, cancel)
				workspaceSheetButton(c, k, "Save", true, edit.busy || strings.TrimSpace(edit.name) == "", save).Grow(1)
			})
			if name.Submitted() {
				save()
			}
		})
	})
}

func (s *Store) saveWorkspaceEdit(wall *workspaceWall, edit *workspaceEdit) {
	backend, ok := s.src.(source.WorkspaceWall)
	name, icon, original := strings.TrimSpace(edit.name), edit.icon, edit.original
	if !ok || edit.busy || name == "" {
		return
	}
	edit.busy, edit.problem = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		var err error
		if name != original.Name {
			err = backend.RenameWorkspace(ctx, original.ID, name)
			if err == nil {
				original.Name = name
			}
		}
		if err == nil && icon != original.Icon {
			err = backend.SetWorkspaceIcon(ctx, original.ID, icon)
		}
		list, listErr := s.src.Workspaces(ctx)
		s.update(func() {
			if s.wall != wall || wall.edit != edit {
				return
			}
			s.listRev++
			if listErr == nil {
				s.applyList(list)
			}
			if err == nil {
				wall.edit = nil
				return
			}
			edit.original, edit.busy, edit.problem = original, false, workspaceError(err)
		})
	}()
}
