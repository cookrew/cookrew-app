package app

import (
	"image"
	"math"

	"github.com/cookrew/cookrew-app/native/core/framepix"
	"github.com/egoist/mygo/ui"
)

// THE DESKTOP'S PAGE AT ITS SCREEN'S OWN SCALE (owner 12-04: the desktop should show
// the browser's own rendering).
//
// A browser card's Chrome runs on this Mac; the desktop draws its frames. Before,
// it asked for none of its screen's scale, so a Retina screen showed a 1x JPEG
// stretched twice over. Measured against Chrome's own rendering of the same page
// at 2x (native/tools/castbench, 1100×720): 21.7 dB, 11% of pixels visibly off.
//
// Now the desktop asks for its screen's scale, and the page comes as Chrome
// draws it at 2x: 29 dB, 3% off, which is Chrome's own picture but for the
// screencast resampling the 3x it is launched at (headless-chrome.ts ·
// --force-device-scale-factor). The frame is drawn at its own size, every pixel
// one of the screen's (pageBox), decoded by the system's decoder into buffers
// that go round (core/framepix: 8.4 ms a 2x frame where MyGo's took 33, so 60
// frames a second stay 60), into one texture updated in place.
//
// What was not taken, measured: lossless frames (PNG) are no nearer Chrome's
// own (30.0 dB, the same resampling) and cost a fifth of the frame rate; a
// screenshot per frame is Chrome's exact 2x (44.8 dB) at 11 frames a second;
// the real Chrome window over the card, or its window captured, would make the
// card's Chrome a visible app (its Dock icon, focus, Spaces) and change its
// fingerprint, and MyGo shows no outside GPU surface.
//
// The page's viewport is one for every viewer: the Mac's scale holds only while
// nobody else watches (browser-viewport.ts · solo). A phone that attaches gets
// the 1x page it always had (owner ruling 11-30: the 0.6.97 path stands).

// pagePix is a cast's frames as the desktop's page draws them.
type pagePix struct {
	scale float64 // what the view asks the page for: its screen's
	pool  framepix.Pool
	bm    *ui.Bitmap
	shown *image.RGBA // the buffer bm shows, back to the pool once another replaces it
	// cssW, cssH are the page's own size in CSS px for the frame shown (meta.deviceWidth).
	cssW, cssH float32
}

// desktopPageScale is the scale to ask a card's page for: the screen's, on the
// desktop, unless the ⋯ switch turned it off. 0: ask none (as before).
func (s *Store) desktopPageScale() float64 {
	if s.PageScale == nil || s.shell.pageOff {
		return 0
	}
	sc := s.PageScale()
	if !(sc > 1) || math.IsInf(sc, 0) {
		return 0
	}
	// A card's Chrome renders at 3x at most (headless-chrome.ts · CAST_SCALE_CEILING).
	return min(sc, 3)
}

// setDesktopPage is the ⋯ switch: kept for this device, and the open page dialled again to take it.
func (s *Store) setDesktopPage(on bool) {
	s.shell.pageOff = !on
	s.saveShellPrefs()
	s.closeCast()
}

// show puts a decoded frame on the page's one texture.
func (p *pagePix) show(img *image.RGBA) *ui.Bitmap {
	if p.bm == nil {
		// The first picture becomes the bitmap's own; the pool never sees its buffer again.
		p.bm = ui.NewBitmap(img)
		return p.bm
	}
	// The texture is kept and its pixels uploaded; the buffer replaced may be decoded into again.
	p.bm.Update(img)
	p.pool.Put(p.shown)
	p.shown = img
	return p.bm
}

// takeDecoded is a frame decoded off the UI thread (two may be on their way at
// once): one older than the frame shown is passed over, and each is answered.
func (v *castView) takeDecoded(m map[string]any, img *image.RGBA) {
	seq, _ := num(m, "seq")
	if img == nil || (v.frame != nil && int(seq) <= v.seq) {
		v.pix.pool.Put(img)
		v.take(m, nil, 0, 0) // passed over: the receipt alone
		return
	}
	if meta, ok := m["meta"].(map[string]any); ok {
		if w, ok := num(meta, "deviceWidth"); ok && w > 0 {
			v.pix.cssW = float32(w)
		}
		if h, ok := num(meta, "deviceHeight"); ok && h > 0 {
			v.pix.cssH = float32(h)
		}
	}
	v.take(m, v.pix.show(img), float32(img.Rect.Dx()), float32(img.Rect.Dy()))
}

// pageNear is how far the view may be from the page's own size and the frame
// still be drawn at it: the viewport's rounding and its hysteresis (12 px).
const pageNear = 16

// pageBox is where a frame pw×ph stands in the view w×h. The desktop's page,
// near the view's size, is drawn at its own CSS size, so each of its pixels is
// one of the screen's (MyGo snaps an image's edges to whole pixels); otherwise
// the frame is fitted in (contain), as it always was.
func (v *castView) pageBox(w, h, pw, ph float32) (x, y, fw, fh float32) {
	if p := v.pix; p != nil && p.cssW > 0 && p.cssH > 0 && abs32(p.cssW-w) <= pageNear && abs32(p.cssH-h) <= pageNear {
		return (w - p.cssW) / 2, (h - p.cssH) / 2, p.cssW, p.cssH
	}
	return containBox(w, h, pw, ph)
}

// containBox is a picture pw×ph fitted whole in w×h, in its middle (.browser-frame-img).
func containBox(w, h, pw, ph float32) (x, y, fw, fh float32) {
	if pw <= 0 || ph <= 0 {
		return 0, 0, w, h
	}
	sc := min(w/pw, h/ph)
	fw, fh = pw*sc, ph*sc
	return (w - fw) / 2, (h - fh) / 2, fw, fh
}

func abs32(f float32) float32 { return float32(math.Abs(float64(f))) }
