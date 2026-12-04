package main

import (
	"bytes"
	"image/jpeg"
	"os"
	"time"

	"github.com/cookrew/cookrew-app/native/core/framepix"
	"github.com/egoist/mygo/ui"
)

// decoders times one frame's decode the ways the desktop can take it: MyGo's
// own (ui.DecodeImage, what cast.go used), Go's image/jpeg alone, and the
// desktop page's (core/framepix: ImageIO on macOS, into a reused buffer).
func decoders(path string) map[string]any {
	raw, err := os.ReadFile(path)
	must(err)
	timeIt := func(f func()) float64 {
		var ms []float64
		for range 12 {
			t := time.Now()
			f()
			ms = append(ms, float64(time.Since(t).Microseconds())/1000)
		}
		return pct(ms, 50)
	}
	out := map[string]any{"file": path, "kb": len(raw) / 1024}
	out["myGoDecodeImage"] = timeIt(func() { _, err := ui.DecodeImage(raw); must(err) })
	out["goJpegOnly"] = timeIt(func() { _, err := jpeg.Decode(bytes.NewReader(raw)); must(err) })
	var pool framepix.Pool
	out["framepix"] = timeIt(func() {
		img, err := pool.Decode(raw)
		must(err)
		pool.Put(img)
	})
	return out
}
