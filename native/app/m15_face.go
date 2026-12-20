package app

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// A FACE THAT MOVES (InkAvatar.tsx and the keyframes in zoom.css). A working
// agent's ensō laps about the ring once every 1.8 s; a waiting one blinks its
// red ring and glyph (1.2 s, ease-in-out, down to 0.2). The rest frames in
// avatars.json are one drawing with its groups flattened in, so the parts that
// move are cut out of the markup and drawn as layers of their own.

// m15FaceLayers is a face's markup cut into what moves: the base (everything
// else), the glyph and the ring.
type m15FaceLayers struct {
	base, glyph, ring string
	// parsed is the face of the base and the glyph's and ring's drawings, which
	// m15LayersOf parses once.
	parsed            *Face
	glyphSVG, ringSVG *ui.SVG
	// fades are the glyph's and the ring's pictures by their size in pixels, for a waiting
	// face's blink (m15_face_paint.go); the UI thread's.
	fades map[m15FadeKey]*ui.Bitmap
}

// m15LayersOf is m15CutFace of f for a phase, cut and parsed once and kept with
// the face. Every frame draws every face on the screen, and a finger panning
// asks one each refresh: cutting a live face's markup again in each (and hashing
// it to find its drawings) took a frame on a phone longer than a refresh, so the
// page lagged the finger (owner 12-10, Android).
func m15LayersOf(f *Face, status string) *m15FaceLayers {
	key := ""
	if m15FaceLive(status) {
		key = status
	}
	m15FaceCutMu.Lock()
	l := f.layers[key]
	m15FaceCutMu.Unlock()
	if l != nil {
		return l
	}
	l = m15CutFace(f.Markup, status)
	l.parsed = &Face{SVG: m15SVGOf(f, l.base), Logo: f.Logo, At: f.At, Markup: f.Markup, Toned: f.Toned}
	if l.glyph != "" {
		l.glyphSVG = m15SVGOf(f, l.glyph)
	}
	if l.ring != "" {
		l.ringSVG = m15SVGOf(f, l.ring)
	}
	m15FaceCutMu.Lock()
	defer m15FaceCutMu.Unlock()
	if was := f.layers[key]; was != nil {
		return was
	}
	if f.layers == nil {
		f.layers = map[string]*m15FaceLayers{}
	}
	f.layers[key] = l
	return l
}

var m15FaceCutMu sync.Mutex

// m15FaceEvery is how often the faces that move are drawn again (25 a second:
// a 1.8 s lap and a 1.2 s blink read smoothly at it, and the screen is not
// redrawn for nothing).
const m15FaceEvery = 40 * time.Millisecond

// runFaceClock redraws the stage while a face on it moves (a working agent's
// ensō, a waiting one's blink). Its clock is the store's, not the draw's: a
// frame that asked for the next one would keep a window that is going nowhere
// redrawing itself, and starve what the source is saying.
func (s *Store) runFaceClock(ctx context.Context) {
	tick := time.NewTicker(m15FaceEvery)
	defer tick.Stop()
	was := false
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			// The flag is set by the last frame drawn (the UI thread's), and
			// taken here: one more frame only while something on it moved.
			live := s.m15.faceDrawn.Swap(false)
			if live || was {
				s.askFaceFrame()
			}
			was = live
		}
	}
}

// askFaceFrame posts one frame for the faces, unless the last one asked has
// not run yet: that one draws them at the clock's newest time anyway. The flag
// is cleared on the UI thread as the request runs (every updater runs what it
// is given: Window.Update queues without dropping).
func (s *Store) askFaceFrame() {
	if !s.m15.clockAsked.CompareAndSwap(false, true) {
		return
	}
	s.update(func() { s.m15.clockAsked.Store(false) })
}

// m15FaceLive says a face of this phase moves on its own.
func m15FaceLive(status string) bool { return status == "working" || status == "waiting" }

// m15CutFace cuts a face's markup for a phase: the top-level groups it is made
// of are the ink-own (the disc and the glyph), the ring of a working or
// waiting agent, and the marks over them (a corner, a seal). Only what moves
// is cut out — a working agent's ring, a waiting agent's ring and glyph — so
// every other phase keeps its drawing whole.
func m15CutFace(markup, status string) *m15FaceLayers {
	live := status == "working" || status == "waiting"
	if !live {
		return &m15FaceLayers{base: markup}
	}
	open, close := strings.Index(markup, ">"), strings.LastIndex(markup, "</svg>")
	if open < 0 || close < open {
		return &m15FaceLayers{base: markup}
	}
	head, body := markup[:open+1], markup[open+1:close]
	glyph, ring := "", ""
	rest, own := body, false
	for {
		s, e := m15FindGroup(rest)
		if s < 0 {
			break
		}
		group := rest[s:e]
		rest = rest[:s] + rest[e:]
		// ink-own holds the disc (in a group of its own) and then the glyph.
		if !own && strings.Count(group, "<g") >= 3 {
			own = true
			at := strings.Index(group, ">") + 1
			if _, discEnd := m15FindGroup(group[at:]); discEnd > 0 {
				g := group[at+discEnd:]
				if gs, ge := m15FindGroup(g); gs >= 0 {
					glyph = g[gs:ge]
					body = strings.Replace(body, glyph, "", 1)
				}
			}
			continue
		}
		// The ensō's lap is what ink-own is followed by: a ring drawn in strokes.
		// (A corner mark is a stroke too, but it is drawn after the ring and is
		// not inside ink-own's turn: only working and waiting come this far.)
		if own && ring == "" && strings.Count(group, "<circle")+strings.Count(group, "<path") > 0 &&
			strings.Count(group, `fill="none"`) > strings.Count(group, `stroke="none"`) {
			ring = group
		}
	}
	if ring != "" {
		body = strings.Replace(body, ring, "", 1)
	}
	return &m15FaceLayers{base: head + body + "</svg>", glyph: strings.TrimSpace(glyph), ring: strings.TrimSpace(ring)}
}

// m15FindGroup is the span of the first group in s: its start, and the index
// past its end. -1, -1 where there is none.
func m15FindGroup(s string) (int, int) {
	i := strings.Index(s, "<g")
	if i < 0 {
		return -1, -1
	}
	depth := 0
	for j := i; j < len(s); {
		next := strings.Index(s[j:], "<g")
		end := strings.Index(s[j:], "</g>")
		switch {
		case next < 0 && end < 0:
			return -1, -1
		case next >= 0 && (end < 0 || next < end):
			depth++
			j += next + 2
		default:
			depth--
			j += end + 4
			if depth == 0 {
				return i, j
			}
		}
	}
	return -1, -1
}

// m15SVGOf is one cut of a face, parsed once and kept with the face: its own
// box, and the defs the base carries.
func m15SVGOf(f *Face, markup string) *ui.SVG {
	if f == nil {
		return nil
	}
	m15FaceCutMu.Lock()
	defer m15FaceCutMu.Unlock()
	if f.cuts == nil {
		f.cuts = map[string]*ui.SVG{}
	}
	if s, ok := f.cuts[markup]; ok {
		return s
	}
	head := f.Markup[:strings.Index(f.Markup, ">")+1]
	svg := ui.MustParseSVG([]byte(head + strings.TrimPrefix(markup, head) + "</svg>"))
	f.cuts[markup] = svg
	return svg
}

// AvatarLive draws a face size DIPs across, moving as its phase says: now is
// the stage's clock in ms, and the ensō turns about the avatar's own centre
// (in its 108-unit box from −4: 54 of 108 across, 54.5 of 108 down).
func (s *Store) avatarLive(c *ui.Context, f *Face, size float32, status string, now float64) ui.Element {
	if f == nil {
		return ui.Box(c).Size(size, size)
	}
	// prefers-reduced-motion (zoom.css): no lap, no blink — the clock held at the
	// animations' start (the ring where it is drawn, the blink fully on).
	reduced := c.Preferences().ReduceMotion
	if reduced {
		now = 0
	}
	_, square := squareFaces()
	live := m15FaceLive(status) && !reduced
	if f.Toned {
		// A toned face holds still: only POI's corner light moves (faceCard), by the face clock.
		if live && square {
			s.m15.faceDrawn.Store(true)
		}
		return faceCard(c, size, status, now, func() { avatarArt(c, f, size) })
	}
	l := m15LayersOf(f, status)
	base := l.parsed
	if fx := s.p8BakeFraction(); fx != 0 && f.Logo == nil {
		if live {
			s.m15.faceDrawn.Store(true)
		}
		return faceCard(c, size, status, now, func() { s.avatarBaked(c, f, l, size, status, now, fx) })
	}
	if live && square {
		s.m15.faceDrawn.Store(true)
	}
	cell := faceCard(c, size, status, now, func() {
		avatarArt(c, base, size)
		if live && !square {
			// What moves is painted at each frame's own time and asks for the next paint itself
			// (m15_face_paint.go): the page is not built again for a ring's turn. A square
			// face's corner light still goes by the face clock, and its layers with it.
			if l.glyph != "" && status != "waiting" {
				At(ui.Image(c, l.glyphSVG).Size(size, size), 0, 0)
			}
			s.faceMoving(c, l, size, status)
			return
		}
		// The glyph is cut out of the base for both phases that move: a waiting
		// one blinks it, a working one keeps it still (only its ring laps).
		switch {
		case l.glyph == "":
		case status == "waiting":
			At(ui.Image(c, l.glyphSVG).Size(size, size).Opacity(float32(zoom.M15InkBlink(now))), 0, 0)
		default:
			At(ui.Image(c, l.glyphSVG).Size(size, size), 0, 0)
		}
		switch {
		case l.ring == "":
		case status == "working":
			At(ui.Image(c, l.ringSVG).Size(size, size).TransformOrigin(54.0/108, 54.5/108).Rotate(float32(zoom.M15InkLap(now))), 0, 0)
		case status == "waiting":
			At(ui.Image(c, l.ringSVG).Size(size, size).Opacity(float32(zoom.M15InkBlink(now))), 0, 0)
		}
	})
	return cell
}

// avatarBaked is avatarLive for a face drawn at fx of a pixel (p8_face_bake.go): its cuts
// rasterized there, on whole pixels, the cell moved back by fx so they are not moved again.
func (s *Store) avatarBaked(c *ui.Context, f *Face, l *m15FaceLayers, size float32, status string, now float64, fx float32) ui.Element {
	cut := func(markup string) ui.Element {
		return At(ui.Image(c, p8BakedSVG(f, markup, size, fx, 0)).Size(size+2, size+2), 0, 0)
	}
	return ui.Box(c).Size(size, size).Children(func() {
		ui.Box(c).Absolute().Left(-1).Top(-1).Size(size+2, size+2).Translate(-fx, 0).Children(func() {
			cut(l.base)
			switch {
			case l.glyph == "":
			case status == "waiting":
				cut(l.glyph).Opacity(float32(zoom.M15InkBlink(now)))
			default:
				cut(l.glyph)
			}
			switch {
			case l.ring == "":
			case status == "working":
				// The ensō turns about the avatar's centre (54, 54.5 of its 108 from −4), in the canvas.
				cut(l.ring).TransformOrigin((1+fx+size*54/108)/(size+2), (1+size*54.5/108)/(size+2)).Rotate(float32(zoom.M15InkLap(now)))
			case status == "waiting":
				cut(l.ring).Opacity(float32(zoom.M15InkBlink(now)))
			}
		})
	})
}
