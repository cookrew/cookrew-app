package app

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// A closer look at a computer's screen. A phone shows a whole display in a hand's width, so two
// fingers bring a part of it nearer, up to 4 times. It is the viewer's alone: the machine is
// told nothing, and what is done on the picture is aimed through it.
//
// Four spaces meet here, and each has one way to the next:
//
//	the view     points of the phone, from the page box's corner
//	the picture  where the frame stands in the view, at its zoom (castZoom.place)
//	the frame    its own pixels (framePoint, over place's rectangle): what the wire speaks
//	the display  points of the machine's screen (its displayScale; the machine's own step)

const (
	zoomMost = 4.0
	zoomSnap = 1.03 // nearer 1 than this is the whole picture
)

// castZoom is how near the picture is, and which of its points is in the middle of the view. It
// keeps the middle, not a corner, so a phone turned or a keyboard raised looks at the same thing.
// The zero value is the whole picture.
type castZoom struct {
	k      float64
	cx, cy float64 // of the picture's width and height
}

func (z castZoom) on() bool { return z.k > 1 }

// place is where a picture pw×ph stands in a view w×h: all of it in the middle, or nearer,
// never with a gap at an edge it is long enough to reach.
func (z castZoom) place(w, h, pw, ph float32) (x, y, fw, fh float32) {
	if pw <= 0 || ph <= 0 {
		return 0, 0, w, h
	}
	sc := min(w/pw, h/ph)
	if !z.on() {
		fw, fh = pw*sc, ph*sc
		return (w - fw) / 2, (h - fh) / 2, fw, fh
	}
	sc *= float32(z.k)
	fw, fh = pw*sc, ph*sc
	return held(w, fw, w/2-float32(z.cx)*fw), held(h, fh, h/2-float32(z.cy)*fh), fw, fh
}

// held is a picture's edge kept where the view has no gap it could fill.
func held(view, long, at float32) float32 {
	if long <= view {
		return (view - long) / 2
	}
	return max(view-long, min(0, at))
}

// castStand is a view and the frame in it.
type castStand struct{ w, h, pw, ph float32 }

func (s castStand) known() bool { return s.w > 0 && s.h > 0 && s.pw > 0 && s.ph > 0 }

// pinched is z brought to `times` as near about the view point from, which has moved to to.
func (z castZoom) pinched(s castStand, from, to spot, times float64) castZoom {
	if !s.known() {
		return z
	}
	x, y, fw, fh := z.place(s.w, s.h, s.pw, s.ph)
	px, py := (from.x-float64(x))/float64(fw), (from.y-float64(y))/float64(fh)
	k := math.Max(1, math.Min(zoomMost, math.Max(1, z.k)*times))
	whole := castZoom{}
	_, _, w1, h1 := whole.place(s.w, s.h, s.pw, s.ph)
	nw, nh := float64(w1)*k, float64(h1)*k
	return castZoom{k: k}.centred(s, to.x-px*nw, to.y-py*nh)
}

// slid is z with its picture moved by so much of the view, and what its edges did not let it move.
func (z castZoom) slid(s castStand, by spot) (castZoom, spot) {
	if !z.on() || !s.known() {
		return z, by
	}
	x, y, _, _ := z.place(s.w, s.h, s.pw, s.ph)
	next := z.centred(s, float64(x)+by.x, float64(y)+by.y)
	nx, ny, _, _ := next.place(s.w, s.h, s.pw, s.ph)
	return next, spot{by.x - float64(nx-x), by.y - float64(ny-y)}
}

// centred is z looking so that its picture's corner stands at x, y, or as near as its edges allow.
func (z castZoom) centred(s castStand, x, y float64) castZoom {
	_, _, fw, fh := z.place(s.w, s.h, s.pw, s.ph)
	z.cx = float64(s.w/2-held(s.w, fw, float32(x))) / float64(fw)
	z.cy = float64(s.h/2-held(s.h, fh, float32(y))) / float64(fh)
	return z
}

// fitKey is the way back to the whole picture, in the frame's row of buttons while it is nearer.
func (v *castView) fitKey(c *ui.Context, k Ink) {
	if !v.zoom.on() {
		steadyGap(c)
		return
	}
	b := ui.Box(c.Key("browser-fit")).MinWidth(44).Height(30).Padding(0, 10).Radius(k.R(6)).Border(1, ui.RGBA(255, 255, 255, 0.4)).
		Background(ui.RGBA(0, 0, 0, 0.55)).AlignItems(ui.Center).Justify(ui.Center).Label("Show the whole screen")
	tapFeel(b.OnClick(func() { v.zoom, v.hand.speed = castZoom{}, spot{} }), k.Ink, k.R(6)).Children(func() {
		ui.Text(c, "Fit").Font(Sans).FontSize(13).FontWeight(600).TextColor(ui.RGB(255, 255, 255)).NoWrap()
	})
}

// zoomRest is how long a zoom stands before the machine is told: each step of size is another
// stream and a key frame, and fingers on their way pass through several.
const zoomRest = 300 * time.Millisecond

// castShows is the zoom the machine was told of, and when it became another.
type castShows struct {
	zoom    float64
	changed time.Time
}

// shownScale is what a view of a screen says with its box: the pixels it has for a point of it,
// times how near the picture is, in half steps. The machine makes the picture that large, in a
// few steps of its own (pixel-instance.ts · captureWant), and one that does not know takes no notice.
func (v *castView) shownScale() float64 {
	pixels := math.Max(1, float64(v.pixels))
	return math.Min(8, math.Round(pixels*math.Max(1, v.shows.zoom)*2)/2)
}

// tellZoom tells the machine how near the picture is once it has stood a while with no finger on it.
func (v *castView) tellZoom(c *ui.Context) {
	h := &v.shows
	zoom := math.Max(1, v.zoom.k)
	if zoom == math.Max(1, h.zoom) {
		h.changed = time.Time{}
		return
	}
	now := c.Now()
	if h.changed.IsZero() || len(v.touch.contacts) > 0 {
		h.changed = now
	}
	if left := zoomRest - now.Sub(h.changed); left > 0 {
		c.After(left)
		return
	}
	h.zoom, h.changed = zoom, time.Time{}
	v.rescale()
}

// keepTypedInView looks at the last tapped spot when the keyboard takes height from a picture
// brought nearer: the middle that stays would often be above the field being typed into.
func (v *castView) keepTypedInView(h float32) {
	if h < v.zoomH && v.zoom.on() && v.kbd.open && !v.hand.tapped.at.IsZero() {
		v.zoom.cy = v.hand.tapped.down
	}
	v.zoomH = h
}
