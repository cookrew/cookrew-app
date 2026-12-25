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
	// pick indexes the screens in the wall's order (wall_store.go · wallView).
	pick    int
	screens []wallScreen
	shots   map[string]ui.ImageSource
	shotAt  map[string]*float64
	// drag and swiped are the swipe (wall_view.go); touch says what the HUD names.
	drag    wallDrag
	swiped  bool
	touch   bool
	leaving string
	leftAt  time.Time
	entered bool
	// from and easeAt are where the screens stood at the pick before this one,
	// and when it changed: the row eases from there to here (workspace-wall.css
	// · .cr-wsw-screen, 300 ms on the bezier).
	from   map[string][4]float64
	easeAt time.Time
	remove *workspaceRemove
	cancel context.CancelFunc
}

type workspaceEdit struct {
	original   WorkspaceMeta
	name, icon string
	busy       bool
	problem    string
}

// canRenameWorkspace is whether this store can rename id: one it lists, on a source that saves names.
func (s *Store) canRenameWorkspace(id string) bool {
	_, ok := s.src.(source.WorkspaceWall)
	return ok && s.wallWorkspace(id).ID != ""
}

// openWorkspaceRename opens the rename sheet for id: from the dock's row, the board or the wall.
func (s *Store) openWorkspaceRename(id string) {
	if s.renaming != nil || !s.canRenameWorkspace(id) {
		return
	}
	ws := s.wallWorkspace(id)
	s.renaming = &workspaceEdit{original: ws, name: ws.Name, icon: ws.Icon}
}

// OpenWorkspaceWall is the wall for a driver (the e2e run): the ⋯ menu no longer offers it.
func (s *Store) OpenWorkspaceWall() { s.openWorkspaceWall() }

func (s *Store) openWorkspaceWall() {
	if s.wall != nil || s.src == nil || len(s.List.Workspaces) == 0 {
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	// It opens on the previous workspace (openingPick), counted over the real ones.
	wall := &workspaceWall{cancel: cancel, pick: openingPick(len(s.List.Workspaces))}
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
			at := make(map[string]*float64)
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
					if shot.At > 0 {
						t := float64(shot.At)
						at[id] = &t
					}
				}
			}
			s.update(func() {
				if s.wall == wall {
					wall.shots, wall.shotAt = images, at
				}
			})
		}()
	}
}

func (s *Store) closeWorkspaceWall() {
	if s.wall != nil {
		s.wall.cancel()
		s.wall, s.renaming = nil, nil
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

func wallButton(c *ui.Context, k Ink, label string, primary bool, click func()) {
	// workspace-wall.css · .cr-wsw-actions button: 700 9px, .1em, padding 7 12.
	bg, fg, border := ui.RGB(255, 255, 255).Alpha(.06), ui.RGB(216, 208, 188), ui.RGB(92, 86, 70)
	if primary {
		bg, fg, border = k.Gold, k.OnGold, ui.RGB(143, 85, 32)
	}
	b := ui.Box(c).Height(28).Padding(0, 12).Radius(k.R(3)).Border(1, border).Background(bg).AlignItems(ui.Center).Justify(ui.Center).
		Label(label).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(9).FontWeight(700).LetterSpacing(.9).TextColor(fg).NoWrap()
	})
	tapButton(b, fg, k.R(3), false, click)
}

// drawWorkspaceMap is WorkspaceMapView: the live canvas as its field of
// rectangles (shared/workspace-map.ts), in an svg 7% in from the glass's
// sides (the padding is the width's, top and bottom too), fitted and centred
// (xMidYMid meet) and clipped to that box, each node filled by its kind with a
// 6-unit rule centred on its edge (workspace-wall.css · .cr-wsw-map). False
// when there is nothing to draw.
func (s *Store) drawWorkspaceMap(c *ui.Context, k Ink) bool {
	if s.Workspace == nil {
		return false
	}
	m := workspaceMapOf(s.Workspace.Nodes)
	if len(m.cells) == 0 {
		return false
	}
	ui.Box(c).Fill().Background(k.Paper).Draw(func(p *ui.Painter, r ui.Rect) {
		pad := r.W * 0.07
		box := ui.Rect{X: r.X + pad, Y: r.Y + pad, W: r.W - 2*pad, H: r.H - 2*pad}
		if box.W <= 0 || box.H <= 0 {
			return
		}
		scale := min(box.W/m.width, box.H/m.height)
		ox, oy := box.X+(box.W-m.width*scale)/2, box.Y+(box.H-m.height*scale)/2
		var clip ui.Path
		clip.MoveTo(box.X, box.Y).LineTo(box.X+box.W, box.Y).LineTo(box.X+box.W, box.Y+box.H).LineTo(box.X, box.Y+box.H).Close()
		sw := 6 * scale
		p.ClipPath(&clip, func() {
			for _, cell := range m.cells {
				fill := ui.RGB(0, 0, 0) // a kind the stylesheet does not name: the svg's own black
				switch cell.kind {
				case "terminal":
					fill = k.Ink
				case "note":
					fill = k.Note
				case "browser":
					fill = k.Card
				}
				at := ui.Rect{X: ox + cell.x*scale, Y: oy + cell.y*scale, W: cell.w * scale, H: cell.h * scale}
				p.Fill(at, fill, 0)
				// The Painter strokes inside its rect: the rect grown by half a stroke centres it on the edge.
				p.Stroke(ui.Rect{X: at.X - sw/2, Y: at.Y - sw/2, W: at.W + sw, H: at.H + sw}, k.Rule, 0, sw)
			}
		})
	})
	return true
}

type workspaceMapCell struct {
	x, y, w, h float32
	kind       string
}

type workspaceMap struct {
	width, height float32
	cells         []workspaceMapCell
}

// workspaceMapOf is workspaceMap (shared/workspace-map.ts): the nodes
// normalised into a box of the canvas's own aspect, its longer side 1000,
// every cell rounded, at least 3, and kept inside the box.
func workspaceMapOf(nodes []Card) workspaceMap {
	if len(nodes) == 0 {
		return workspaceMap{}
	}
	left, top := math.Inf(1), math.Inf(1)
	right, bottom := math.Inf(-1), math.Inf(-1)
	for _, n := range nodes {
		w, h := math.Max(1, float64(n.Size.Width)), math.Max(1, float64(n.Size.Height))
		x, y := float64(n.Position.X), float64(n.Position.Y)
		left, top = math.Min(left, x), math.Min(top, y)
		right, bottom = math.Max(right, x+w), math.Max(bottom, y+h)
	}
	spanX, spanY := math.Max(1, right-left), math.Max(1, bottom-top)
	scale := 1000 / math.Max(spanX, spanY)
	width, height := math.Max(1, jsRound(spanX*scale)), math.Max(1, jsRound(spanY*scale))
	m := workspaceMap{width: float32(width), height: float32(height)}
	for _, n := range nodes {
		x := jsRound((float64(n.Position.X) - left) * scale)
		y := jsRound((float64(n.Position.Y) - top) * scale)
		w := math.Min(math.Max(3, jsRound(math.Max(1, float64(n.Size.Width))*scale)), width-x)
		h := math.Min(math.Max(3, jsRound(math.Max(1, float64(n.Size.Height))*scale)), height-y)
		m.cells = append(m.cells, workspaceMapCell{float32(x), float32(y), float32(w), float32(h), n.Kind})
	}
	return m
}

var workspaceIcons = []string{"🗂", "🚀", "🧪", "🛠", "📚", "🎨", "🌱", "🔒", "⭐", "🐛", "🎮", "🏠"}

func (s *Store) workspaceEditSheet(c *ui.Context, k Ink, w, h float32) {
	edit := s.renaming
	cancel := func() {
		if !edit.busy {
			s.renaming = nil
		}
	}
	if c.Shortcut(0, ui.KeyEscape) || c.Shortcut(0, ui.KeyBack) {
		cancel()
		if s.renaming == nil {
			return
		}
	}
	width := min(float32(360), w-32)
	ui.Box(c).Absolute().Top(0).Left(0).Size(w, h).ZIndex(105).Background(ui.RGB(16, 13, 8).Alpha(.55)).OnClick(cancel).Children(func() {
		ui.Column(c).Width(width).Padding(14).Gap(8).Background(k.Card).Border(2, k.Rule).Radius(k.R(4)).Shadow(4, 4, 0, 0, k.shadow(k.Shadow)).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Children(func() {
			ui.Text(c, "RENAME WORKSPACE").Font(Mono).FontSize(9).LetterSpacing(1).TextColor(k.Muted)
			name := imeTextInputBase(c.Key("workspace-edit-name"), &edit.name).Label("Workspace name").FillWidth().Height(34).Padding(0, 8).
				Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Rule).Radius(k.R(3)).AutoFocus().Disabled(edit.busy)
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
						tapFeel(ui.Box(c).Size(32, 32).Radius(k.R(3)).Border(1, border).Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).
							Label("Icon "+icon).Disabled(edit.busy).OnClick(func() { edit.icon = icon }), k.Ink, k.R(3)).Children(func() { ui.Text(c, icon).FontSize(16) })
					}
				})
			}
			if edit.problem != "" {
				ui.Text(c, edit.problem).Font(Sans).FontSize(12).TextColor(k.Wait).Wrap().Width(width - 28)
			}
			save := func() { s.saveWorkspaceEdit(edit) }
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

func (s *Store) saveWorkspaceEdit(edit *workspaceEdit) {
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
			// The list first: the name is saved even when its sheet is gone.
			s.listRev++
			if listErr == nil {
				s.applyList(list)
			}
			if s.renaming != edit {
				return
			}
			if err == nil {
				s.renaming = nil
				return
			}
			edit.original, edit.busy, edit.problem = original, false, workspaceError(err)
		})
	}()
}
