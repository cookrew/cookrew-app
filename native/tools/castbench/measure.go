package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/draw"
	_ "image/jpeg"
	"image/png"
	"math"
	"os"
	"sync"
	"time"

	"github.com/egoist/mygo/ui"
)

type rgba struct {
	w, h int
	pix  []uint8
}

func decodeRGBA(raw []byte) (*rgba, error) {
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	b := src.Bounds()
	dst := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(dst, dst.Bounds(), src, b.Min, draw.Src)
	return &rgba{w: b.Dx(), h: b.Dy(), pix: dst.Pix}, nil
}

// at samples p at (x, y) of a target tw×th with the GPU's linear filter
// (pixel centres aligned), as the view draws a smaller frame stretched.
func (p *rgba) at(x, y, tw, th int) (r, g, b float64) {
	if p.w == tw && p.h == th {
		i := (y*p.w + x) * 4
		return float64(p.pix[i]), float64(p.pix[i+1]), float64(p.pix[i+2])
	}
	fx := (float64(x)+0.5)*float64(p.w)/float64(tw) - 0.5
	fy := (float64(y)+0.5)*float64(p.h)/float64(th) - 0.5
	x0, y0 := int(math.Floor(fx)), int(math.Floor(fy))
	ax, ay := fx-float64(x0), fy-float64(y0)
	px := func(x, y int) (float64, float64, float64) {
		x = min(max(x, 0), p.w-1)
		y = min(max(y, 0), p.h-1)
		i := (y*p.w + x) * 4
		return float64(p.pix[i]), float64(p.pix[i+1]), float64(p.pix[i+2])
	}
	r00, g00, b00 := px(x0, y0)
	r10, g10, b10 := px(x0+1, y0)
	r01, g01, b01 := px(x0, y0+1)
	r11, g11, b11 := px(x0+1, y0+1)
	lerp := func(a, b, c, d float64) float64 {
		return (a*(1-ax)+b*ax)*(1-ay) + (c*(1-ax)+d*ax)*ay
	}
	return lerp(r00, r10, r01, r11), lerp(g00, g10, g01, g11), lerp(b00, b10, b01, b11)
}

// compare is the frame as drawn at the display's pixels against Chrome's
// own rendering: luma PSNR, mean error, and the share of pixels off by more
// than 24 levels (a difference anyone sees on text).
func compare(ref, img *rgba) map[string]any {
	var se, ae float64
	off, offTop := 0, 0
	bx0, by0, bx1, by1 := ref.w, ref.h, 0, 0
	n := ref.w * ref.h
	for y := 0; y < ref.h; y++ {
		for x := 0; x < ref.w; x++ {
			i := (y*ref.w + x) * 4
			yr := 0.299*float64(ref.pix[i]) + 0.587*float64(ref.pix[i+1]) + 0.114*float64(ref.pix[i+2])
			r, g, b := img.at(x, y, ref.w, ref.h)
			yi := 0.299*r + 0.587*g + 0.114*b
			d := yr - yi
			se += d * d
			ae += math.Abs(d)
			if math.Abs(d) > 24 {
				off++
				if y < ref.h/12 {
					offTop++ // the bench's own fixed corner box and field
				}
				bx0, by0, bx1, by1 = min(bx0, x), min(by0, y), max(bx1, x), max(by1, y)
			}
		}
	}
	mse := se / float64(n)
	psnr := 99.0
	if mse > 0 {
		psnr = 10 * math.Log10(255*255/mse)
	}
	return map[string]any{"psnrDb": round1(psnr), "meanErr": round1(ae/float64(n)*10) / 10, "visiblyOffPct": round1(float64(off)/float64(n)*1000) / 10,
		"offInTopBand": offTop, "offBox": []int{bx0, by0, bx1, by1}}
}

// writeCrop puts a stretch of text from Chrome's own rendering beside the
// same stretch as the view draws it, device pixel for device pixel.
func writeCrop(path string, ref, img *rgba) error {
	x0, y0, cw, ch := 40, 120, 700, 340
	out := image.NewRGBA(image.Rect(0, 0, cw*2+8, ch))
	for y := 0; y < ch; y++ {
		for x := 0; x < cw; x++ {
			i := ((y0+y)*ref.w + x0 + x) * 4
			o := (y*out.Bounds().Dx() + x) * 4
			copy(out.Pix[o:o+4], ref.pix[i:i+4])
			r, g, b := img.at(x0+x, y0+y, ref.w, ref.h)
			o = (y*out.Bounds().Dx() + cw + 8 + x) * 4
			out.Pix[o], out.Pix[o+1], out.Pix[o+2], out.Pix[o+3] = uint8(r+0.5), uint8(g+0.5), uint8(b+0.5), 255
		}
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return png.Encode(f, out)
}

// decodeCost is MyGo's decode of one frame (cast.go · ui.DecodeImage), ms.
func decodeCost(raw []byte) map[string]float64 {
	var ms []float64
	for range 8 {
		t := time.Now()
		_, err := ui.DecodeImage(raw)
		must(err)
		ms = append(ms, float64(time.Since(t).Microseconds())/1000)
	}
	return map[string]float64{"p50": pct(ms, 50), "p95": pct(ms, 95)}
}

// linkCost is the owner link's half on the Go side (ownerlink/codec.go): one
// frame's line parsed and its bytes taken out of base64, ms.
func linkCost(raw []byte) float64 {
	line, _ := json.Marshal(map[string]any{"t": "event", "channel": "$port:message", "args": []any{1, map[string]any{
		"t": "frame", "seq": 1, "jpeg": map[string]any{"$bytes": base64.StdEncoding.EncodeToString(raw)},
	}}})
	var ms []float64
	for range 8 {
		t := time.Now()
		var v any
		must(json.Unmarshal(line, &v))
		s := v.(map[string]any)["args"].([]any)[1].(map[string]any)["jpeg"].(map[string]any)["$bytes"].(string)
		_, err := base64.StdEncoding.DecodeString(s)
		must(err)
		ms = append(ms, float64(time.Since(t).Microseconds())/1000)
	}
	return pct(ms, 50)
}

var palette = [][3]float64{{255, 0, 0}, {0, 200, 0}, {0, 0, 255}, {255, 255, 0}, {255, 0, 255}, {0, 255, 255}, {0, 0, 0}, {255, 128, 0}}

// marker is which colour the page's corner box shows (page.html · bump).
func marker(raw []byte) int {
	img, err := decodeRGBA(raw)
	if err != nil {
		return -1
	}
	s := img.w * 14 / 1100
	if s >= img.w {
		s = img.w / 2
	}
	r, g, b := img.at(s, s, img.w, img.h)
	best, bd := -1, math.MaxFloat64
	for k, p := range palette {
		d := (r-p[0])*(r-p[0]) + (g-p[1])*(g-p[1]) + (b-p[2])*(b-p[2])
		if d < bd {
			best, bd = k, d
		}
	}
	return best
}

func mouse(c *cdp, kind string, x, y float64, extra map[string]any) {
	p := map[string]any{"type": kind, "x": x, "y": y, "button": "left", "clickCount": 1}
	if kind == "mouseWheel" || kind == "mouseMoved" {
		p["button"] = "none"
	}
	for k, v := range extra {
		p[k] = v
	}
	c.send("Input.dispatchMouseEvent", p)
}

// latencies is input sent to Chrome → the first frame that shows it arrived, ms.
func latencies(c *cdp, frames <-chan frame, n int) map[string]any {
	last := quiet(frames, 300*time.Millisecond, frame{})
	measure := func(act func()) []float64 {
		var ms []float64
		for range n {
			last = quiet(frames, 250*time.Millisecond, last)
			base := marker(last.raw)
			t0 := time.Now()
			act()
			deadline := time.After(2 * time.Second)
		wait:
			for {
				select {
				case f := <-frames:
					last = f
					if marker(f.raw) != base {
						ms = append(ms, float64(f.at.Sub(t0).Microseconds())/1000)
						break wait
					}
				case <-deadline:
					break wait
				}
			}
		}
		return ms
	}
	click := measure(func() {
		mouse(c, "mousePressed", 600, 400, nil)
		mouse(c, "mouseReleased", 600, 400, nil)
	})
	mouse(c, "mousePressed", 190, 14, nil)
	mouse(c, "mouseReleased", 190, 14, nil)
	text := measure(func() { c.send("Input.insertText", map[string]any{"text": "a"}) })
	wheel := measure(func() { mouse(c, "mouseWheel", 600, 400, map[string]any{"deltaX": 0, "deltaY": 120}) })
	sum := func(v []float64) map[string]any {
		return map[string]any{"p50": pct(v, 50), "p95": pct(v, 95), "n": len(v)}
	}
	return map[string]any{"click": sum(click), "text": sum(text), "wheel": sum(wheel)}
}

// scrolling is three seconds of wheel at 60 a second: frames Chrome made, and
// frames a view that decodes them as cast.go does (latest only, two in flight) could show.
func scrolling(c *cdp, frames <-chan frame) map[string]any {
	quiet(frames, 300*time.Millisecond, frame{})
	var mu sync.Mutex
	var pending *frame
	shown, decode := 0, []float64{}
	wake := make(chan struct{}, 1)
	done := make(chan struct{})
	go func() {
		for {
			select {
			case <-done:
				return
			case <-wake:
			}
			mu.Lock()
			f := pending
			pending = nil
			mu.Unlock()
			if f == nil {
				continue
			}
			t := time.Now()
			if _, err := ui.DecodeImage(f.raw); err == nil {
				mu.Lock()
				shown++
				decode = append(decode, float64(time.Since(t).Microseconds())/1000)
				mu.Unlock()
			}
		}
	}()
	var gaps, sizes []float64
	got := 0
	var prev time.Time
	stop := time.After(3 * time.Second)
	tick := time.NewTicker(16 * time.Millisecond)
	defer tick.Stop()
	k := 0
loop:
	for {
		select {
		case <-stop:
			break loop
		case <-tick.C:
			k++
			dy := 60.0
			if k > 95 {
				dy = -60
			}
			mouse(c, "mouseWheel", 600, 400, map[string]any{"deltaX": 0, "deltaY": dy})
		case f := <-frames:
			got++
			sizes = append(sizes, float64(len(f.raw))/1024)
			if !prev.IsZero() {
				gaps = append(gaps, float64(f.at.Sub(prev).Microseconds())/1000)
			}
			prev = f.at
			mu.Lock()
			pending = &f
			mu.Unlock()
			select {
			case wake <- struct{}{}:
			default:
			}
		}
	}
	time.Sleep(200 * time.Millisecond)
	close(done)
	mu.Lock()
	defer mu.Unlock()
	_, _ = c.call("Runtime.evaluate", map[string]any{"expression": "scrollTo(0,0)"})
	return map[string]any{
		"chromeFps": round1(float64(got) / 3), "shownFps": round1(float64(shown) / 3),
		"gapP50": pct(gaps, 50), "gapP95": pct(gaps, 95), "kbP50": pct(sizes, 50),
		"decodeP50": pct(decode, 50), "decodeP95": pct(decode, 95),
	}
}
