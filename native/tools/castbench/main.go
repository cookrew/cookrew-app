// Command castbench measures a browser card's live picture as the desktop
// gets it: Chrome launched with the card's own flags, the screencast started
// as headless-chrome.ts · ensureScreencast starts it, frames decoded by
// MyGo's own decoder, and every picture compared with Chrome's own lossless
// rendering at the display's scale. It is the measurement behind the desktop
// native page (docs: native/app/desktop_page.go).
//
// From native/ (the page is tools/castbench/page.html: text, a field, and a
// corner box that changes colour on each click, key and scroll):
//
//	mkdir -p /tmp/dnp-bench && go run ./tools/castbench -out /tmp/dnp-bench
//	go run ./tools/castbench -w 1720 -h 1000 -only today-1x-jpeg60,2x-jpeg60   # a full-screen card
//	go run ./tools/castbench -only shots                                       # screenshots as a stream
//	go run ./tools/castbench -decode /tmp/dnp-bench/frame-2x-jpeg60.jpeg       # the decoders on a saved frame
//
// The app's own view on the same Chrome: DNP_CHROME_PAGE=file://$PWD/tools/castbench/page.html
// go test ./app -run TestDesktopPageOnRealChrome -v (desktop_page_chrome_test.go).
package main

import (
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type config struct {
	name    string
	scale   float64
	format  string
	quality int
	cast    float64 // the screencast's maxWidth/maxHeight per CSS px; 0 = scale
}

func main() {
	chrome := flag.String("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "Chrome binary")
	here, _ := filepath.Abs("tools/castbench/page.html")
	page := flag.String("page", "file://"+here, "page to load")
	out := flag.String("out", "/tmp/dnp-bench", "where crops and results go")
	w := flag.Int("w", 1100, "viewport width, CSS px")
	h := flag.Int("h", 720, "viewport height, CSS px")
	samples := flag.Int("n", 12, "latency samples per input kind")
	only := flag.String("only", "", "comma-separated config names")
	decode := flag.String("decode", "", "time the decoders on these frames (comma-separated) and stop")
	flag.Parse()
	if *decode != "" {
		for _, p := range strings.Split(*decode, ",") {
			b, _ := json.Marshal(decoders(p))
			fmt.Println(string(b))
		}
		return
	}

	configs := []config{
		{"today-1x-jpeg60", 1, "jpeg", 60, 0},
		{"2x-jpeg60", 2, "jpeg", 60, 0},
		{"2x-jpeg90", 2, "jpeg", 90, 0},
		{"2x-jpeg100", 2, "jpeg", 100, 0},
		{"2x-png", 2, "png", 0, 0},
		{"2x-png-max3", 2, "png", 0, 3},
		{"3x-png", 3, "png", 0, 0},
		{"2x-jpeg90-max3", 2, "jpeg", 90, 3},
	}
	profile, err := os.MkdirTemp("", "castbench-profile-")
	must(err)
	defer os.RemoveAll(profile)
	cmd, wsURL, err := launchChrome(*chrome, profile, *page, *w, *h)
	must(err)
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	c, err := dialCDP(wsURL)
	must(err)
	_, err = c.call("Page.enable", nil)
	must(err)
	time.Sleep(time.Second)

	ref := reference(c, *w, *h)
	must(os.WriteFile(filepath.Join(*out, "reference-2x.png"), ref.raw, 0o644))
	results := []map[string]any{}
	if *only == "shots" {
		for _, f := range []string{"jpeg", "png"} {
			r := shots(c, *w, *h, f, 90, ref.img)
			b, _ := json.Marshal(r)
			fmt.Println(string(b))
		}
		return
	}
	for _, cf := range configs {
		if *only != "" && !strings.Contains(","+*only+",", ","+cf.name+",") {
			continue
		}
		r := run(c, cf, *w, *h, *samples, ref, *out)
		results = append(results, r)
		b, _ := json.Marshal(r)
		fmt.Println(string(b))
	}
	b, _ := json.MarshalIndent(map[string]any{"viewport": []int{*w, *h}, "results": results}, "", "  ")
	must(os.WriteFile(filepath.Join(*out, fmt.Sprintf("results-%dx%d.json", *w, *h)), b, 0o644))
}

// setMetrics is headless-chrome.ts · applyViewport.
func setMetrics(c *cdp, w, h int, scale float64) {
	_, err := c.call("Emulation.setDeviceMetricsOverride", map[string]any{
		"width": w, "height": h, "deviceScaleFactor": scale, "mobile": false, "screenWidth": w, "screenHeight": h,
	})
	must(err)
	_, _ = c.call("Runtime.evaluate", map[string]any{"expression": "scrollTo(0,0); document.activeElement && document.activeElement.blur && document.activeElement.blur()"})
	time.Sleep(700 * time.Millisecond)
}

type picture struct {
	raw []byte
	img *rgba
}

// reference is Chrome's own rendering at the display's scale, lossless.
func reference(c *cdp, w, h int) picture {
	setMetrics(c, w, h, 2)
	res, err := c.call("Page.captureScreenshot", map[string]any{"format": "png"})
	must(err)
	var shot struct {
		Data string `json:"data"`
	}
	must(json.Unmarshal(res, &shot))
	raw, err := base64.StdEncoding.DecodeString(shot.Data)
	must(err)
	img, err := decodeRGBA(raw)
	must(err)
	return picture{raw: raw, img: img}
}

type frame struct {
	raw []byte
	at  time.Time
}

// screencast starts the stream as ensureScreencast does and hands back its
// frames, acknowledged at once (headless-chrome.ts · onScreencastFrame).
func screencast(c *cdp, cf config, w, h int) (<-chan frame, func()) {
	frames := make(chan frame, 1024)
	stop := make(chan struct{})
	go func() {
		for {
			select {
			case <-stop:
				return
			case ev, ok := <-c.events:
				if !ok {
					return
				}
				if ev.Method != "Page.screencastFrame" {
					continue
				}
				var p struct {
					Data      string `json:"data"`
					SessionID int    `json:"sessionId"`
				}
				if json.Unmarshal(ev.Params, &p) != nil {
					continue
				}
				c.send("Page.screencastFrameAck", map[string]any{"sessionId": p.SessionID})
				raw, err := base64.StdEncoding.DecodeString(p.Data)
				if err == nil {
					select {
					case frames <- frame{raw: raw, at: ev.at}:
					default:
					}
				}
			}
		}
	}()
	cast := cf.cast
	if cast == 0 {
		cast = cf.scale
	}
	params := map[string]any{"format": cf.format, "maxWidth": int(float64(w) * cast), "maxHeight": int(float64(h) * cast), "everyNthFrame": 1}
	if cf.format == "jpeg" {
		params["quality"] = cf.quality
	}
	_, err := c.call("Page.startScreencast", params)
	must(err)
	return frames, func() {
		_, _ = c.call("Page.stopScreencast", nil)
		close(stop)
	}
}

// quiet drains frames until none came for d; it returns the last.
func quiet(frames <-chan frame, d time.Duration, last frame) frame {
	for {
		select {
		case f := <-frames:
			last = f
		case <-time.After(d):
			return last
		}
	}
}

func pct(values []float64, p float64) float64 {
	if len(values) == 0 {
		return 0
	}
	s := append([]float64(nil), values...)
	sort.Float64s(s)
	i := int(float64(len(s)-1) * p / 100)
	return round1(s[i])
}

func round1(v float64) float64 { return float64(int(v*10+0.5)) / 10 }

func run(c *cdp, cf config, w, h, n int, _ picture, out string) map[string]any {
	// A fresh page for each: the last one's input left its marks (the corner's colour, typed text).
	_, err := c.call("Page.reload", map[string]any{"ignoreCache": true})
	must(err)
	time.Sleep(time.Second)
	ref := reference(c, w, h)
	must(os.WriteFile(filepath.Join(out, "reference-"+cf.name+".png"), ref.raw, 0o644))
	setMetrics(c, w, h, cf.scale)
	frames, stop := screencast(c, cf, w, h)
	defer stop()
	still := quiet(frames, 800*time.Millisecond, frame{})
	r := map[string]any{"config": cf.name}
	if still.raw == nil {
		r["error"] = "no frame"
		return r
	}
	img, err := decodeRGBA(still.raw)
	must(err)
	must(os.WriteFile(filepath.Join(out, "frame-"+cf.name+"."+cf.format), still.raw, 0o644))
	r["frameBytes"] = len(still.raw)
	r["frameSize"] = []int{img.w, img.h}
	r["fidelity"] = compare(ref.img, img)
	must(writeCrop(filepath.Join(out, "crop-"+cf.name+".png"), ref.img, img))
	r["decodeMs"] = decodeCost(still.raw)
	r["linkMs"] = linkCost(still.raw)
	r["latency"] = latencies(c, frames, n)
	r["scroll"] = scrolling(c, frames)
	return r
}
