package app

import (
	"math"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// THE CREW'S LIGHT (⋯ → Agent light; zoom-frame.ts · paint's fold and glow,
// ZoomView.tsx · .zv-glow and .zv-fold). The renderer draws no cable between
// agents: their ties show as faces of light under the crew. Hovering a face
// folds the crew round it (the agent a peak, its ties ridges, the others a
// step back); at rest the crew is lit as the row says: only the hovered
// fold, every agent its own peak, or one terrain. The faces are the paper a
// little lighter or darker, never a colour of their own.

// crewFold is the fold round the hovered face over the crew resting at rest,
// at this frame's zoom, and how much the crew's ties (so its light) show.
func (s *Store) crewFold(rest map[string]zoom.Pos, ties []zoom.Tie) (zoom.CrewFold, float64) {
	z, P := 1.0, 0.0
	m := s.m15.m
	if m != nil && s.m15.ok {
		d := zoom.M15Derive(m.Dir, m.V)
		z, P = d.Z, d.P
	}
	pc := zoom.M15Ease(P)
	tieIn := zoom.TieIn(z, P)
	// An open card is the card stop (v = 2): the fold gives way there, the light at rest stays.
	if s.card != "" {
		z = 2
	}
	fw := 0.0
	if m != nil {
		if _, ok := rest[m.Hover.ID]; ok && m.Hover.Amt > 0.001 {
			fw = zoom.FoldWeight(m.Hover.Amt, z, pc)
		}
	}
	var hovered string
	if m != nil {
		hovered = m.Hover.ID
	}
	return zoom.NewCrewFold(rest, ties, hovered, fw), tieIn
}

// crewHover tells the zoom's motion which face the pointer rests on ("" for
// none); a change starts the fold's easing, so it asks for the next frame.
func (s *Store) crewHover(c *ui.Context, id string) {
	m := s.m15.m
	if m == nil || id == s.hoverFace {
		return
	}
	s.hoverFace = id
	m.SetHover(id)
	c.Invalidate()
}

// crewLight draws the light at rest and the fold's faces, under the faces.
func (s *Store) crewLight(c *ui.Context, k Ink, K cam, w, h float64, rest map[string]zoom.Pos, ties []zoom.Tie, fold zoom.CrewFold, tieIn float64) {
	mode := s.shell.lightNow()
	var glow []zoom.FoldFace
	if mode != "hover" && tieIn > 0.01 {
		glow = zoom.RestLight(mode, rest, ties)
	}
	foldA := 1.0
	if k.Dark {
		foldA = 1.3 // skin-look.ts · --zv-fold-a
	}
	layer := func(key string, faces []zoom.FoldFace, o float64) {
		// Always there, so the faces after it keep their places as the light comes and goes.
		e := ui.Box(c.Key(key)).Absolute().Left(0).Top(0).Size(float32(w), float32(h)).PassThrough()
		if len(faces) == 0 || o < 0.001 {
			return
		}
		e.Opacity(float32(math.Round(o*1000) / 1000)).Draw(func(p *ui.Painter, r ui.Rect) {
			paintFoldFaces(p, r, K, faces, k.Paper, foldA)
		})
	}
	layer("crew-glow", glow, zoom.RestLightOpacity(mode, len(glow) > 0, tieIn, fold.FW))
	layer("crew-fold", fold.Faces(), fold.FW*tieIn)
}

// paintFoldFaces fills each face with the paper toned toward white or black
// (foldFacesSvg's color-mix in srgb), strongest at its peak and gone into the
// paper at its rim: a gradient from the peak to the rim's middle.
func paintFoldFaces(p *ui.Painter, r ui.Rect, K cam, faces []zoom.FoldFace, paper ui.Color, foldA float64) {
	at := func(q zoom.Pos) (float64, float64) { return float64(r.X) + K.X(q.X), float64(r.Y) + K.Y(q.Y) }
	for _, f := range faces {
		var xs, ys [3]float64
		for i, q := range f.Pts {
			xs[i], ys[i] = at(q)
		}
		var path ui.Path
		path.MoveTo(float32(xs[0]), float32(ys[0])).LineTo(float32(xs[1]), float32(ys[1])).LineTo(float32(xs[2]), float32(ys[2])).Close()
		white, share := zoom.FoldTone(f)
		toward := ui.Color{A: 255}
		if white {
			toward = ui.Color{R: 255, G: 255, B: 255, A: 255}
		}
		col := paper.Mix(toward, float32(share)/100)
		rx, ry := at(zoom.FoldRim(f))
		p.FillPathGradient(&path, foldGradient(xs, ys, rx, ry, col, foldA))
	}
}

// foldGradient is SVG's userSpaceOnUse gradient from the peak (xs[0], ys[0])
// to the rim (rx, ry), as a CSS-style one across the face's bounds (mygo's
// FillPathGradient): the same direction, its stops placed where the peak and
// the rim fall along that line.
func foldGradient(xs, ys [3]float64, rx, ry float64, col ui.Color, foldA float64) ui.LinearGradient {
	stopsAt := func(t0, t1 float64) []ui.GradientStop {
		out := make([]ui.GradientStop, len(zoom.FoldStops))
		for i, st := range zoom.FoldStops {
			out[i] = ui.GradientStop{Color: col.Alpha(float32(math.Min(1, st.Alpha*foldA))), At: float32(t0 + st.At*(t1-t0))}
		}
		return out
	}
	dx, dy := rx-xs[0], ry-ys[0]
	l := math.Hypot(dx, dy)
	if l < 1e-6 {
		return ui.LinearGradient{Stops: stopsAt(0, 0)}
	}
	ux, uy := dx/l, dy/l
	minX, maxX := math.Min(xs[0], math.Min(xs[1], xs[2])), math.Max(xs[0], math.Max(xs[1], xs[2]))
	minY, maxY := math.Min(ys[0], math.Min(ys[1], ys[2])), math.Max(ys[0], math.Max(ys[1], ys[2]))
	half := (math.Abs((maxX-minX)*ux) + math.Abs((maxY-minY)*uy)) / 2
	if half < 1e-6 {
		return ui.LinearGradient{Stops: stopsAt(0, 0)}
	}
	cx, cy := (minX+maxX)/2, (minY+maxY)/2
	along := func(x, y float64) float64 { return ((x-cx)*ux + (y-cy)*uy + half) / (2 * half) }
	// CSS angles: 0deg points up, 90deg right — the line's direction is (sin a, −cos a).
	angle := math.Atan2(ux, -uy) * 180 / math.Pi
	return ui.LinearGradient{Angle: float32(angle), Stops: stopsAt(along(xs[0], ys[0]), along(rx, ry))}
}
