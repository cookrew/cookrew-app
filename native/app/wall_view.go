package app

import (
	"math"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// The screen wall as the renderer draws it (WorkspaceWall.tsx,
// workspace-wall.css): each workspace a screen turned in 3D on a row seen in
// perspective from 50% 43% of the stage, the picked one facing you with its
// label under it, the neighbours tilted 34° with their reflection, the NEW
// screen last. Every number comes from wall_store.go (workspace-wall-store.ts).
// A swipe anywhere on the wall pans the row; a tap on a neighbour picks it, on
// the picked one opens it. Opening squares the screen up (140 ms), carries it
// onto the stage (300 ms, FLIP) while the workspace mounts under it, and fades.

const (
	wallSquareMS = 140
	wallFlipMS   = 300
	wallFadeMS   = 130
	wallSwipePX  = 6
)

// wallDrag is a press on the wall: where the pick was, how far it has gone.
type wallDrag struct {
	pick   int
	x0     float64 // where the press began, in the wall's own x
	dx     float32 // how far the finger has gone from it
	moved  bool
	active bool
}

// wallFaces is the list as the wall reads it.
func (s *Store) wallFaces() []wallFace {
	faces := make([]wallFace, 0, len(s.List.Workspaces))
	for _, ws := range s.List.Workspaces {
		faces = append(faces, wallFace{ID: ws.ID, Name: ws.Name, Icon: iconOrFolder(ws.Icon), Dir: ws.Dir})
	}
	return faces
}

func iconOrFolder(icon string) string {
	if icon == "" {
		return "🗂"
	}
	return icon
}

// wallModel is the wall's view-model at this stage size.
func (s *Store) wallModel(wall *workspaceWall, w, h float32) wallViewModel {
	height := float64(h)
	return wallView(withNewScreen(s.wallFaces()), s.shell.recent, s.List.ActiveID, wall.pick, float64(w), &height, wall.shotAt, float64(time.Now().UnixMilli()))
}

func (s *Store) workspaceWallView(c *ui.Context, k Ink, ww, wh float32) {
	wall := s.wall
	// A thumb, not a mouse (coarsePointer): the HUD says what a thumb does.
	wall.touch = c.Preferences().Pointer == ui.PointerCoarse
	w, h := ww, wh-s.headH()
	view := s.wallModel(wall, w, h)
	count := len(view.Screens)
	wall.screens = view.Screens
	if wall.leaving == "" && s.creating == nil && wall.edit == nil && wall.remove == nil && s.m13.share == nil {
		switch {
		case c.Shortcut(0, ui.KeyEscape):
			s.closeWorkspaceWall()
			return
		case c.Shortcut(0, ui.KeyRight), c.Shortcut(0, ui.KeyTab):
			s.wallPickTo(wall, stepPick(wall.pick, count, 1))
		case c.Shortcut(0, ui.KeyLeft), c.Shortcut(ui.Shift, ui.KeyTab):
			s.wallPickTo(wall, stepPick(wall.pick, count, -1))
		case c.Shortcut(0, ui.KeyEnter):
			if view.Picked >= 0 {
				s.enterWallScreen(wall, view.Screens[view.Picked])
			}
			if s.wall == nil {
				return
			}
		}
		view = s.wallModel(wall, w, h)
	}
	// The row's move from the pick before this one (wallPickTo), and its next
	// frame while it is still going.
	moving := false
	if !wall.easeAt.IsZero() {
		moving = true
		wall.wallEase(view.Screens, float64(time.Since(wall.easeAt).Milliseconds()))
		moving = !wall.easeAt.IsZero()
	}
	tier := view.Tier
	cx, cy := w/2, h*0.43
	leaving := wall.leaving != ""
	root := ui.Box(c).Absolute().Top(s.headH()).Left(0).Size(w, h).ZIndex(101).Clip().Label("Switch workspace")
	if moving {
		root.Children(func() {
			ui.Box(c).Absolute().Size(1, 1).PassThrough().Draw(func(p *ui.Painter, _ ui.Rect) { p.AnimationFrame() })
		})
	}
	root.Children(func() {
		// Lights down: a cream canvas only reads as a lit screen in a dark room.
		wash := ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).RadialGradient(ui.RadialGradient{Center: ui.Point{X: .5, Y: .42}, Stops: []ui.GradientStop{
			{At: 0, Color: ui.RGB(16, 13, 8).Alpha(.88)}, {At: .66, Color: ui.RGB(16, 13, 8).Alpha(.965)}, {At: 1, Color: ui.RGB(16, 13, 8).Alpha(.99)},
		}}).HandleInput(func(ev ui.InputEvent) bool {
			// The floor is a swipe surface and a way out (the wash's onClick).
			if s.wallPointer(wall, tier, count, ev) && ev.Kind == ui.InputPointerUp && !wall.drag.moved && !leaving {
				s.closeWorkspaceWall()
			}
			return true
		})
		if leaving {
			wash.Opacity(float32(1 - wall.progress(0, wallFlipMS)))
		}
		for i := range view.Screens {
			sc := view.Screens[i]
			if sc.Opacity == 0 {
				continue
			}
			s.wallScreenView(c, k, wall, sc, i, tier, cx, cy, count)
		}
		if !leaving && view.Picked >= 0 && s.creating == nil && wall.edit == nil && wall.remove == nil && s.m13.share == nil {
			s.wallActions(c, k, wall, view.Screens[view.Picked])
		}
		s.wallHUD(c, k, w, h, wall.touch)
	})
	if leaving {
		s.wallLanding(c, wall)
	}
}

// wallPointer is one pointer event over the floor (WorkspaceWall · onPointer*):
// the wash is the whole wall, untransformed, so its x IS the wall's.
func (s *Store) wallPointer(wall *workspaceWall, tier WallTier, count int, ev ui.InputEvent) bool {
	return s.wallPointerAt(wall, tier, count, float64(ev.X), ev)
}

// wallPointerAt is one pointer event at a point of the wall (WorkspaceWall ·
// onPointer*): a press remembers the pick and where it began, a move pans the
// row by whole steps as the finger goes (90px or 70% of the first neighbour's
// offset), and the release ends the gesture — the caller decides a tap from
// `moved`. It answers whether it was a pointer event it took.
func (s *Store) wallPointerAt(wall *workspaceWall, tier WallTier, count int, x float64, ev ui.InputEvent) bool {
	d := &wall.drag
	switch ev.Kind {
	case ui.InputPointerDown:
		if wall.leaving != "" {
			return false
		}
		*d = wallDrag{pick: wall.pick, x0: x, active: true}
		return true
	case ui.InputPointerMove:
		if !d.active {
			return false
		}
		// Every point comes to the wall's own x (wallXOf, where the screen knows
		// its place), so the row turning under the finger cannot skew it.
		d.dx = float32(d.x0 - x)
		if !d.moved && float32(math.Abs(float64(d.dx))) > wallSwipePX {
			d.moved = true
		}
		if d.moved {
			step := math.Max(90, tier.StepA*0.7)
			s.wallPickTo(wall, max(0, min(count-1, d.pick+int(jsRound(float64(d.dx)/step)))))
		}
		return true
	case ui.InputPointerUp:
		if !d.active {
			return false
		}
		wall.swiped = d.moved
		d.active = false
		// The pick already went with the finger; the release only settles it.
		if d.moved {
			step := math.Max(90, tier.StepA*0.7)
			s.wallPickTo(wall, max(0, min(count-1, d.pick+int(jsRound(float64(d.dx)/step)))))
		}
		return true
	}
	return false
}

// wallXOf is a point of a screen's own box, in the wall's x: the screen stands
// at X, turned by Rotate and scaled, about its centre (cx in the wall).
func wallXOf(sc wallScreen, cx, localX float64, sw float64) float64 {
	return cx + (localX-sw/2)*sc.Scale*math.Cos(sc.Rotate*math.Pi/180) + sc.X
}

// progress is how far the landing is through [from, from+span] ms, 0 to 1.
func (wall *workspaceWall) progress(from, span float64) float64 {
	t := float64(time.Since(wall.leftAt).Milliseconds()) - wallSquareMS - from
	return math.Max(0, math.Min(1, t/span))
}

// wallPickTo moves the wall's pick: the screens keep where they stood at the
// one before, and the row eases from there (workspace-wall.css · .cr-wsw-screen,
// transform 300 ms cubic-bezier(.22,.72,.24,1)).
func (s *Store) wallPickTo(wall *workspaceWall, pick int) {
	if pick == wall.pick || wall.leaving != "" {
		return
	}
	from := make(map[string][4]float64, len(wall.screens))
	for _, sc := range wall.screens {
		from[sc.ID] = [4]float64{sc.X, sc.Z, sc.Rotate, sc.Scale}
	}
	wall.from, wall.easeAt, wall.pick = from, time.Now(), pick
}

// wallEase moves each screen from where it stood at the pick before, ms into
// the row's move; past the move it forgets where that was.
func (wall *workspaceWall) wallEase(screens []wallScreen, ms float64) {
	if wall.easeAt.IsZero() {
		return
	}
	if ms >= zoom.M15WallMoveMS || len(wall.from) == 0 {
		wall.easeAt, wall.from = time.Time{}, nil
		return
	}
	k := zoom.M15WallMove(ms)
	for i := range screens {
		f, ok := wall.from[screens[i].ID]
		if !ok {
			continue
		}
		sc := &screens[i]
		sc.From, sc.Ease = f, ms
		sc.X = f[0] + (sc.X-f[0])*k
		sc.Z = f[1] + (sc.Z-f[1])*k
		sc.Rotate = f[2] + (sc.Rotate-f[2])*k
		sc.Scale = f[3] + (sc.Scale-f[3])*k
	}
}

func (s *Store) wallScreenView(c *ui.Context, k Ink, wall *workspaceWall, sc wallScreen, index int, tier WallTier, cx, cy float32, count int) {
	sw, sh := float32(tier.ScreenW), float32(tier.ScreenH)
	t := ui.Scaling(float32(sc.Scale), float32(sc.Scale)).Then(ui.RotationY(float32(sc.Rotate))).
		Then(ui.Translation3D(float32(sc.X), 0, float32(sc.Z))).Then(ui.Perspective(float32(tier.Perspective)))
	landing := wall.leaving == sc.ID
	opacity := float32(1)
	if wall.leaving != "" {
		if landing {
			// Squared up, then carried onto the stage (flipOnto), then faded.
			e := float32(easeLanding(wall.progress(0, wallFlipMS)))
			dx, dy, scale := flipOnto(float64(cx-sw/2), float64(cy-sh/2), float64(sw), float64(sh), 0, 0, float64(cx*2), float64(cy/0.43))
			t = ui.Scaling(1+(float32(scale)-1)*e, 1+(float32(scale)-1)*e).Then(ui.Translation(float32(dx)*e, float32(dy)*e))
			opacity = 1 - float32(wall.progress(wallFlipMS, wallFadeMS))
		} else {
			opacity = 0
		}
	}
	if opacity <= 0 {
		return
	}
	border, ring := ui.RGB(58, 53, 41), ui.Transparent
	if sc.Picked {
		border, ring = k.Gold, ui.RGB(143, 85, 32)
	}
	// A screen takes its own pointer (HandleInput): the press pans the row, and a release
	// that did not move picks it or opens it (WorkspaceWall · onPointer* + the screen's click).
	el := ui.Box(c).Absolute().Left(cx-sw/2).Top(cy-sh/2).Size(sw, sh).ZIndex(sc.ZIndex).Transform(t).Opacity(opacity).
		Key("wall-" + sc.ID).Label(strings.TrimSpace(sc.Icon + " " + sc.Name)).HandleInput(func(ev ui.InputEvent) bool {
		// The pointer's x is the screen's own: the wall's is worked out from
		// where the screen stands (wallXOf), so a row moving under the finger
		// does not skew the swipe.
		x := wallXOf(sc, float64(cx), float64(ev.X), float64(sw))
		if !s.wallPointerAt(wall, tier, count, x, ev) || ev.Kind != ui.InputPointerUp || wall.drag.moved || wall.leaving != "" || landing {
			return true
		}
		if sc.Picked {
			s.enterWallScreen(wall, sc)
		} else {
			s.wallPickTo(wall, index)
		}
		return true
	})
	el.Children(func() {
		bezel := ui.Box(c).Absolute().Left(0).Top(0).Size(sw, sh).Background(ui.RGB(13, 11, 7)).Radius(k.R(6)).Border(1, border).Padding(6)
		if sc.New && !sc.Picked {
			bezel.BorderStyle(ui.BorderDashed)
		}
		if sc.Picked {
			bezel.Shadow(0, 0, 0, 2, k.shadow(ring)).Shadow(0, 30, 72, 0, k.shadow(ui.RGB(0, 0, 0).Alpha(.68)))
		} else {
			bezel.Shadow(0, 26, 60, 0, k.shadow(ui.RGB(0, 0, 0).Alpha(.62)))
		}
		if landing {
			bezel.Radius(k.R(0)).Padding(0)
		}
		bezel.Children(func() {
			s.wallGlass(c, k, wall, sc)
		})
		if sc.Age != "" {
			ui.Text(c, sc.Age).Font(k.mono()).FontSize(10).TextColor(ui.RGB(0xcf, 0xc7, 0xb4)).Background(ui.RGB(18, 15, 9).Alpha(.6)).
				Padding(2, 6).Radius(k.R(3)).Absolute().Right(8).Bottom(7).ZIndex(3)
		}
		// The sheen: light off the glass, top left.
		ui.Box(c).Absolute().Left(0).Top(0).Size(sw, sh).Radius(k.R(6)).PassThrough().LinearGradient(ui.LinearGradient{
			From: ui.RGB(255, 255, 255).Alpha(.16), To: ui.RGB(255, 255, 255).Alpha(0), Angle: 118, Start: 0, End: .46})
		if sc.Shade > 0 {
			ui.Box(c).Absolute().Left(0).Top(0).Size(sw, sh).Radius(k.R(6)).PassThrough().Background(ui.RGB(0x12, 0x10, 0x0a)).Opacity(float32(sc.Shade))
		}
		if sc.Mirror && wall.shots[sc.ID] != nil {
			mirrorH := float32(78)
			if tier.ScreenW <= 196 {
				mirrorH = 38
			} else if tier.ScreenW <= 300 {
				mirrorH = 56
			}
			ui.Box(c).Absolute().Left(0).Top(sh).Size(sw, mirrorH).Clip().PassThrough().Opacity(.2).Children(func() {
				ui.Image(c, wall.shots[sc.ID]).Size(sw, sh).Fit(ui.Cover).TransformOrigin(.5, 0).Transform(ui.Scaling(1, -1))
				ui.Box(c).Absolute().Left(0).Top(0).Size(sw, mirrorH).LinearGradient(ui.LinearGradient{
					From: ui.RGB(16, 13, 8).Alpha(.2), To: ui.RGB(16, 13, 8), Angle: 180})
			})
		}
		if sc.Picked && !landing {
			ui.Column(c).Absolute().Left(0).Top(sh + 6).Width(sw).AlignItems(ui.Center).Children(func() {
				ui.Text(c, k.caps(sc.Icon+" "+sc.Name)).Font(k.mono()).FontSize(12).FontWeight(700).LetterSpacing(k.track(1.56)).
					TextColor(ui.RGB(251, 248, 241)).SingleLine().Height(20).LineHeight(1.66)
				dir := sc.Dir
				if sc.Live {
					dir += " · here now"
				}
				ui.Text(c, dir).Font(k.mono()).FontSize(11).TextColor(ui.RGB(164, 155, 134)).SingleLine().Margin(5, 0, 0, 0)
			})
		}
	})
}

// easeLanding is the landing's own motion: the screen's move on the stylesheet's
// curve, cubic-bezier(.22,.72,.24,1) (parity/oracle/motion-css.mjs pins it).
func easeLanding(t float64) float64 { return zoom.M15WallMove(t * zoom.M15WallMoveMS) }

// wallGlass is what a screen carries: its picture, the live one's shape, or a sentence.
func (s *Store) wallGlass(c *ui.Context, k Ink, wall *workspaceWall, sc wallScreen) {
	bg := k.Paper
	shot := wall.shots[sc.ID]
	switch {
	case sc.New:
		bg = ui.RGB(0x1a, 0x18, 0x11)
	case shot == nil && !(sc.Live && s.Workspace != nil && len(s.Workspace.Nodes) > 0):
		bg = ui.RGB(0x17, 0x15, 0x0f)
	}
	ui.Column(c).Fill().Radius(k.R(2)).Clip().Background(bg).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		blank := func(words string) {
			ui.Text(c, words).Font(k.mono()).FontSize(9).FontWeight(700).LetterSpacing(k.track(1.26)).TextColor(ui.RGB(0x6e, 0x68, 0x5c)).Padding(0, 10).TextAlign(ui.Center)
		}
		switch {
		case sc.New:
			ui.Column(c).Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "+").Font(k.mono()).FontSize(26).FontWeight(700).LineHeight(1).TextColor(k.Gold)
				blank("NEW WORKSPACE")
			})
		case shot != nil:
			ui.Image(c, shot).Fill().Fit(ui.Cover)
		case sc.Live && s.drawWorkspaceMap(c, k):
		default:
			blank("NO SNAPSHOT YET")
		}
	})
}

// wallActions is the strip under the picked screen (WallActions).
func (s *Store) wallActions(c *ui.Context, k Ink, wall *workspaceWall, sc wallScreen) {
	ui.Row(c).Absolute().Left(12).Right(12).Bottom(42).Justify(ui.Center).Gap(8).Wrap().ZIndex(25).Children(func() {
		if sc.New {
			wallButton(c, k, "New workspace…", true, func() { s.enterWallScreen(wall, sc) })
			return
		}
		open := "Open"
		if sc.Live {
			open = "Back"
		}
		wallButton(c, k, open, true, func() { s.enterWallScreen(wall, sc) })
		wallButton(c, k, "New workspace…", false, func() { s.startWorkspaceCreate() })
		wallButton(c, k, "Rename…", false, func() {
			if ws := s.wallWorkspace(sc.ID); ws.ID != "" {
				wall.edit = &workspaceEdit{original: ws, name: ws.Name, icon: ws.Icon}
			}
		})
		wallButton(c, k, "Directories", false, func() { s.openWorkspaceDirectories(sc.ID) })
		if len(s.List.Workspaces) > 1 {
			wallButton(c, k, "Remove…", false, func() { s.askRemoveWorkspace(wall, sc.ID) })
		} else {
			ui.Text(c, "The last workspace stays.").Font(k.mono()).FontSize(11).TextColor(ui.RGB(255, 255, 255).Alpha(.7)).AlignSelf(ui.Center)
		}
		wallButton(c, k, "History", false, func() {
			s.closeWorkspaceWall()
			s.openMetrics()
		})
		// Share into a sandbox device, or bring its changes back: the desktop window's bridge only.
		if _, ok := s.shareSource(); ok {
			wallButton(c, k, "Sandbox…", false, func() {
				if ws := s.wallWorkspace(sc.ID); ws.ID != "" {
					s.openSandboxShare(ws.ID, ws.Name)
				}
			})
		}
	})
}

// wallHUD names the keys, or on a phone what a thumb does. Its words are labels (the skin's
// label face and case, skin_labels.go); the keys themselves stay mono, as a <kbd> does.
func (s *Store) wallHUD(c *ui.Context, k Ink, w, h float32, touch bool) {
	word := func(t string) {
		ui.Text(c, k.caps(t)).Font(k.mono()).FontSize(9).FontWeight(700).LetterSpacing(k.track(1.08)).TextColor(ui.RGB(141, 132, 113)).NoWrap()
	}
	kbd := func(t string) {
		ui.Text(c, t).Font(Mono).FontSize(9).TextColor(ui.RGB(0xc9, 0xc0, 0xaa)).Padding(1, 5).Background(ui.RGB(255, 255, 255).Alpha(.06)).
			Border(1, ui.RGB(0x5c, 0x56, 0x46)).NoWrap()
	}
	ui.Row(c).Absolute().Left(0).Width(w).Bottom(14).Height(12).Justify(ui.Center).AlignItems(ui.Center).Gap(5).ZIndex(25).PassThrough().Children(func() {
		if touch {
			word("SWIPE TO LOOK · TAP TO OPEN")
			return
		}
		kbd("←")
		kbd("→")
		word("PICK ·")
		kbd("ENTER")
		word("OPEN ·")
		kbd("ESC")
		word("CANCEL")
	})
}

// enterWallScreen is the handoff: NEW opens the create sheet; a workspace squares up, lands, and mounts under it.
func (s *Store) enterWallScreen(wall *workspaceWall, sc wallScreen) {
	if wall.leaving != "" {
		return
	}
	if sc.New {
		s.startWorkspaceCreate()
		return
	}
	if s.wallWorkspace(sc.ID).ID == "" {
		return
	}
	wall.leaving, wall.leftAt, wall.entered = sc.ID, time.Now(), false
}

// wallLanding runs the handoff's clock: the workspace mounts as the flip begins, the wall goes after the fade.
func (s *Store) wallLanding(c *ui.Context, wall *workspaceWall) {
	ui.Box(c).Absolute().Size(1, 1).PassThrough().Draw(func(p *ui.Painter, _ ui.Rect) { p.AnimationFrame() })
	if !wall.entered && time.Since(wall.leftAt) >= wallSquareMS*time.Millisecond {
		wall.entered = true
		if wall.leaving != s.List.ActiveID {
			s.openCrew(wall.leaving)
		}
	}
	if time.Since(wall.leftAt) >= (wallSquareMS+wallFlipMS+wallFadeMS)*time.Millisecond {
		s.closeWorkspaceWall()
	}
}
