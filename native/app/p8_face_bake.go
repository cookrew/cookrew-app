package app

import (
	"fmt"
	"math"
	"strings"

	"github.com/egoist/mygo/ui"
)

// A FACE AT A FRACTION OF A PIXEL. Chrome rasterizes an avatar's svg where it falls: in the
// bar, at the nav's fraction (p6NavShift). MyGo draws an svg as a bitmap made on the pixel
// grid and resamples it when it is moved by a fraction: a quarter of a pixel takes 44% of its
// edges' contrast, a half 59% (the "softer, a pixel larger" face). So a face to be drawn at
// a fraction is drawn on whole pixels instead, a pixel wider each side, its viewBox moved by
// the fraction: its vectors are rasterized once, already where Chrome puts them.

// p8BakedSVG is markup (a cut of f, as m15SVGOf takes it) drawn size px across, moved fx, fy
// px (|fx|, |fy| < 1) inside a canvas size+2 across whose (0, 0) is 1 px up and left of it.
func p8BakedSVG(f *Face, markup string, size, fx, fy float32) *ui.SVG {
	if f == nil {
		return nil
	}
	key := fmt.Sprintf("baked|%.3f|%.3f|%.1f|%s", fx, fy, size, markup)
	m15FaceCutMu.Lock()
	defer m15FaceCutMu.Unlock()
	if f.cuts == nil {
		f.cuts = map[string]*ui.SVG{}
	}
	if s, ok := f.cuts[key]; ok {
		return s
	}
	head := f.Markup[:strings.Index(f.Markup, ">")+1]
	var vx, vy, vw, vh float64
	at := strings.Index(head, `viewBox="`)
	if at < 0 {
		return nil
	}
	if _, err := fmt.Sscanf(head[at+len(`viewBox="`):], "%g %g %g %g", &vx, &vy, &vw, &vh); err != nil {
		return nil
	}
	end := at + len(`viewBox="`) + strings.Index(head[at+len(`viewBox="`):], `"`)
	k := vw / float64(size) // units per pixel
	box := fmt.Sprintf(`viewBox="%g %g %g %g"`, vx-(1+float64(fx))*k, vy-(1+float64(fy))*k*vh/vw, vw+2*k, vh+2*k*vh/vw)
	moved := head[:at] + box + head[end+1:]
	svg := ui.MustParseSVG([]byte(moved + strings.TrimPrefix(markup, head) + "</svg>"))
	f.cuts[key] = svg
	return svg
}

// p8BakeFraction is the fraction a face's svgs are to be rasterized at, while one is being drawn
// (attentionStack sets it to its nav shift); 0 draws them as they always were.
func (s *Store) p8BakeFraction() float32 {
	// At the crew's and the artifacts' stops the stage under the bar is live (its faces' ink,
	// its pages), and Chrome draws the bar as a layer of its own over it: rasterized on that
	// layer's pixels and laid at the nav's fraction, resampled as MyGo's bitmap is (P6's bars
	// measure softer baked: 3.91 -> 4.28). Over a still stage it rasterizes the faces in place.
	// So too a machine's page inside this one (its frame is a layer: MachineGuestView), and a
	// phone's bar, which is no centred nav and keeps P6's unsnap (p6NavShift).
	if s.stop != StopWorkspaces && s.stop != StopDevices || s.p6.guestIn || s.p6.narrow {
		return 0
	}
	if b := s.p6.bake; math.Abs(float64(b)) > 0.01 {
		return b
	}
	return 0
}
