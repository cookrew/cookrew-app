package main

import (
	"encoding/base64"
	"encoding/json"
	"time"
)

// shots is the other way to a picture: Page.captureScreenshot asked again and
// again (it draws at the emulated scale itself, where the screencast resamples
// the process's forced one). How many a second while the page scrolls, how
// long each takes, and how close one is to Chrome's own rendering.
func shots(c *cdp, w, h int, format string, quality int, ref *rgba) map[string]any {
	setMetrics(c, w, h, 2)
	params := map[string]any{"format": format, "optimizeForSpeed": true}
	if format != "png" {
		params["quality"] = quality
	}
	take := func() ([]byte, float64) {
		t := time.Now()
		res, err := c.call("Page.captureScreenshot", params)
		must(err)
		var shot struct {
			Data string `json:"data"`
		}
		must(json.Unmarshal(res, &shot))
		raw, err := base64.StdEncoding.DecodeString(shot.Data)
		must(err)
		return raw, float64(time.Since(t).Microseconds()) / 1000
	}
	raw, _ := take()
	img, err := decodeRGBA(raw)
	must(err)
	fid := compare(ref, img)
	var ms []float64
	stop := time.Now().Add(3 * time.Second)
	k := 0
	for time.Now().Before(stop) {
		k++
		dy := 60.0
		if k%40 >= 20 {
			dy = -60
		}
		mouse(c, "mouseWheel", 600, 400, map[string]any{"deltaX": 0, "deltaY": dy})
		_, d := take()
		ms = append(ms, d)
	}
	_, _ = c.call("Runtime.evaluate", map[string]any{"expression": "scrollTo(0,0)"})
	return map[string]any{"config": "shot-" + format, "fidelity": fid, "frameBytes": len(raw), "fps": round1(float64(len(ms)) / 3), "shotP50": pct(ms, 50), "shotP95": pct(ms, 95), "decodeMs": decodeCost(raw)}
}
