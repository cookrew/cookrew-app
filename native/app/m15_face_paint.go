package app

import (
	"math"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// A FACE THAT MOVES IS PAINTED, NOT BUILT (owner 12-20: the app held most of a core while nobody
// touched it). A working agent's ring laps and a waiting one's ring and glyph blink all day; the
// face clock used to post a whole new frame for them 25 times a second, and a frame builds, lays
// out and commits every element of the page (12 ms and 3.8 MB on the owner's workspace). What
// moves is now drawn by the paint at the frame's own time and asks for the next paint itself
// (Painter.After, m15FaceEvery on: 25 a second, as the clock asked): the window paints the last
// frame's elements again, 0.4 ms, and builds only when something changes. A window out of sight
// is not painted at all (MyGo holds what moves until some of it shows).

type m15FadeKey struct {
	svg  *ui.SVG
	w, h int
}

// faceTime is the faces' clock at a paint, in ms: the tests' when they hold it, else the frame's.
func (s *Store) faceTime(p *ui.Painter) float64 {
	if s.p6.faceAt != nil {
		return s.p6.faceAt()
	}
	return float64(p.Now().UnixMilli())
}

// faceMoving draws a live face's moving layers over its base: a working one's ring turned about
// the avatar's own centre (54 of 108 across, 54.5 of 108 down), a waiting one's glyph and ring
// at the blink's opacity.
func (s *Store) faceMoving(c *ui.Context, l *m15FaceLayers, size float32, status string) {
	ui.Box(c).Absolute().Left(0).Top(0).Size(size, size).PassThrough().Draw(func(p *ui.Painter, r ui.Rect) {
		now := s.faceTime(p)
		switch status {
		case "working":
			if l.ring != "" {
				p.Transform(ui.Rotation(float32(zoom.M15InkLap(now))), r.X+r.W*54.0/108, r.Y+r.H*54.5/108, func() {
					p.Image(l.ringSVG, r, ui.Contain)
				})
			}
		case "waiting":
			op := zoom.M15InkBlink(now)
			if l.glyph != "" {
				l.fade(p, l.glyphSVG, r, op)
			}
			if l.ring != "" {
				l.fade(p, l.ringSVG, r, op)
			}
		}
		p.After(m15FaceEvery)
	})
}

// fade paints one layer at an opacity, where the Image element it replaces
// put it: the picture fitted in r as Contain fits it, then snapped to whole
// pixels. The painter has no opacity of its own, so the layer is a bitmap
// of those pixels, tinted.
func (l *m15FaceLayers) fade(p *ui.Painter, svg *ui.SVG, r ui.Rect, opacity float64) {
	if svg == nil {
		return
	}
	sw, sh := svg.Size()
	if sw <= 0 || sh <= 0 {
		return
	}
	k := min(r.W/sw, r.H/sh)
	dst := ui.Rect{X: r.X + (r.W-sw*k)*0.5, Y: r.Y + (r.H-sh*k)*0.5, W: sw * k, H: sh * k}
	scale := p.Scale()
	px := func(v float32) int { return int(math.Round(float64(v * scale))) }
	w, h := px(dst.X+dst.W)-px(dst.X), px(dst.Y+dst.H)-px(dst.Y)
	if w <= 0 || h <= 0 || w > m15FadeMost || h > m15FadeMost {
		return
	}
	key := m15FadeKey{svg, w, h}
	bm := l.fades[key]
	if bm == nil {
		if l.fades == nil || len(l.fades) >= m15FadeKept {
			l.fades = map[m15FadeKey]*ui.Bitmap{}
		}
		bm = ui.NewBitmap(svg.Image(w, h, nil))
		l.fades[key] = bm
	}
	p.ImageRegion(bm, ui.Rect{}, dst, ui.ImageOptions{Tint: ui.RGBA(255, 255, 255, float32(min(1, max(0, opacity))))})
}

// m15FadeMost is the largest layer, in pixels a side, kept as a bitmap;
// m15FadeKept how many sizes of a face's layers are kept at once.
const (
	m15FadeMost = 1024
	m15FadeKept = 16
)
