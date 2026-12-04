// Package framepix decodes a browser card's frames for the desktop's own view
// of the page (app/desktop_page.go): into buffers it keeps and hands round
// again, with the system's decoder where there is one. Measured on an M1 Pro
// (native/tools/castbench), a 2200×1440 frame of a page: ImageIO 8.6 ms, where
// MyGo's ui.DecodeImage (Go's image/jpeg and a conversion) took 33 ms — the
// difference between 60 frames a second at the display's own scale and 30.
package framepix

import (
	"errors"
	"image"
	"sync"
)

// maxSide is the most a frame may be on a side: a page is at most 2048 CSS px
// at 3x (6144), and a GPU texture past 16384 aborts the app (12-04 crash).
const maxSide = 8192

// keep is how many buffers a pool holds for the next frames: one shown, two decoding.
const keep = 3

// Pool hands out the buffers frames are decoded into. Safe for concurrent use.
type Pool struct {
	mu   sync.Mutex
	free [][]byte
}

// Decode decodes a JPEG or PNG into an opaque RGBA picture whose pixels are
// one of the pool's buffers: Put it back once nothing shows it any more.
func (p *Pool) Decode(raw []byte) (*image.RGBA, error) {
	w, h, ok := Size(raw)
	if !ok {
		return nil, errors.New("framepix: not a JPEG or PNG frame")
	}
	if w <= 0 || h <= 0 || w > maxSide || h > maxSide {
		return nil, errors.New("framepix: frame too large to show")
	}
	buf := p.get(w * h * 4)
	if err := decodeInto(raw, buf, w, h); err != nil {
		p.putBuf(buf)
		return nil, err
	}
	return &image.RGBA{Pix: buf, Stride: w * 4, Rect: image.Rect(0, 0, w, h)}, nil
}

// Put gives a picture's buffer back for a later frame. nil is nothing.
func (p *Pool) Put(img *image.RGBA) {
	if img != nil {
		p.putBuf(img.Pix)
	}
}

func (p *Pool) get(n int) []byte {
	p.mu.Lock()
	defer p.mu.Unlock()
	for i, b := range p.free {
		if len(b) == n {
			p.free = append(p.free[:i], p.free[i+1:]...)
			return b
		}
	}
	return make([]byte, n)
}

func (p *Pool) putBuf(b []byte) {
	if len(b) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.free) >= keep {
		// The oldest goes: after a resize, it is of the size no frame has any more.
		p.free = p.free[1:]
	}
	p.free = append(p.free, b)
}

func (p *Pool) kept() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.free)
}
