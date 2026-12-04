package app

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
	"golang.org/x/net/websocket"
)

// THE DESKTOP PAGE ON A REAL CHROME (opt-in: DNP_CHROME_PAGE=file:///…/page.html).
//
// The app's own view (castView, its decoder, pageBox, its input) on the real
// Chrome the cards run, launched with the cards' flags: a CDP line stands in
// for the daemon's cast (cast-viewer.ts: viewport offer → device metrics and a
// screencast at quality 60, frames with their meta, input back in CSS px). The
// window is a Tester at 2x. What it shows of the page is compared with
// Chrome's own rendering at 2x, and input is timed to the frame that shows it
// on the view. DNP_OUT keeps the pictures. The page is native/tools/castbench's.

func TestDesktopPageOnRealChrome(t *testing.T) {
	page := os.Getenv("DNP_CHROME_PAGE")
	if page == "" {
		t.Skip("DNP_CHROME_PAGE not set")
	}
	out := os.Getenv("DNP_OUT")
	for _, on := range []bool{false, true} {
		name := "before"
		var scale func() float64
		if on {
			name, scale = "after", func() float64 { return 2 }
		}
		t.Run(name, func(t *testing.T) { realChromeRun(t, page, out, name, scale) })
	}
}

func realChromeRun(t *testing.T, page, out, name string, scale func() float64) {
	ch := launchCardChrome(t, page)
	src := chromeSource{accountSource: &accountSource{fx: loadFixture(t)}, ch: ch}
	s, tt, _, r, poll := dnpPageOn(t, src, scale)
	v := s.cast
	// The page's own rendering at the screen's scale, of the same page now.
	shown := image.NewRGBA(tt.Image().Rect)
	copy(shown.Pix, tt.Image().Pix)
	ref := ch.screenshot2x(t, v.w, v.h)
	// The view's own metrics and screencast again (the line applies its offer once more).
	v.offer(false)
	poll("the page again", func() bool { return v.frame != nil && v.frameRev == v.revision })
	// The page's box on the screen, in device pixels.
	px, py := int(math.Round(float64(r.X*2))), int(math.Round(float64(r.Y*2)))
	cw, chh := min(ref.Rect.Dx(), int(r.W*2)), min(ref.Rect.Dy(), int(r.H*2))
	// Away from the rounded corners and the live dot.
	m := 40
	psnr, off := compareRegion(ref, shown, px, py, m, m, cw-2*m, chh-2*m)
	t.Logf("%s: frame %v×%v for a %d×%d page; on screen against Chrome's own 2x: %.1f dB, %.2f%% visibly off", name, v.frameW, v.frameH, v.w, v.h, psnr, off)
	if out != "" {
		savePNG(t, filepath.Join(out, "app-"+name+".png"), shown.SubImage(image.Rect(px, py, px+cw, py+chh)))
		savePNG(t, filepath.Join(out, "app-reference.png"), ref)
	}
	// Input to the view's next frame that shows it: the page's corner box changes colour on each.
	marker := func() [3]uint8 {
		c := tt.Image().RGBAAt(px+28, py+28)
		return [3]uint8{c.R, c.G, c.B}
	}
	timeIt := func(kind string, act func()) []float64 {
		var ms []float64
		for range 12 {
			time.Sleep(250 * time.Millisecond)
			poll("quiet", func() bool { return true })
			before := marker()
			t0 := time.Now()
			act()
			deadline := time.Now().Add(2 * time.Second)
			poll(kind, func() bool { return marker() != before || time.Now().After(deadline) })
			if marker() != before {
				ms = append(ms, float64(time.Since(t0).Microseconds())/1000)
			}
		}
		return ms
	}
	cx, cy := r.X+r.W/2, r.Y+r.H/2
	click := timeIt("click", func() { tt.ClickAt(cx, cy) })
	tt.ClickAt(r.X+190, r.Y+14) // the page's field
	text := timeIt("text", func() { tt.Type("a") })
	wheel := timeIt("wheel", func() { tt.Scroll(cx, cy, 0, 120) })
	t.Logf("%s: input → on the view, p50/p95 ms: click %v/%v (n=%d), typing %v/%v (n=%d), wheel %v/%v (n=%d)", name,
		p(click, 50), p(click, 95), len(click), p(text, 50), p(text, 95), len(text), p(wheel, 50), p(wheel, 95), len(wheel))
	if len(click) < 8 || len(text) < 8 {
		t.Fatalf("input did not reach the page: %d clicks, %d keys seen", len(click), len(text))
	}
	if scale != nil && off > 6 {
		t.Fatalf("the desktop page is %.2f%% off Chrome's own pixels", off)
	}
}

func p(v []float64, q float64) float64 {
	if len(v) == 0 {
		return 0
	}
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	return math.Round(s[int(float64(len(s)-1)*q/100)]*10) / 10
}

func compareRegion(ref, shown *image.RGBA, ox, oy, x0, y0, w, h int) (psnr, offPct float64) {
	var se float64
	off, n := 0, 0
	for y := y0; y < y0+h; y++ {
		for x := x0; x < x0+w; x++ {
			a, b := ref.RGBAAt(x, y), shown.RGBAAt(ox+x, oy+y)
			ya := 0.299*float64(a.R) + 0.587*float64(a.G) + 0.114*float64(a.B)
			yb := 0.299*float64(b.R) + 0.587*float64(b.G) + 0.114*float64(b.B)
			d := ya - yb
			se += d * d
			if math.Abs(d) > 24 {
				off++
			}
			n++
		}
	}
	return 10 * math.Log10(255*255/(se/float64(n)+1e-9)), float64(off) / float64(n) * 100
}

func savePNG(t *testing.T, path string, img image.Image) {
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		t.Fatal(err)
	}
}

// dnpPageOn is dnpPage on another source.
func dnpPageOn(t *testing.T, src source.Source, scale func() float64) (*Store, *ui.Tester, source.Source, ui.Rect, func(string, func() bool)) {
	t.Helper()
	updates := make(chan func(), 1024)
	s := &Store{stop: StopArtifacts, PageScale: scale}
	ctx := t.Context()
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetScale(2)
	poll := func(what string, ready func() bool) {
		t.Helper()
		deadline := time.Now().Add(20 * time.Second)
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
				for more := true; more; {
					select {
					case fn := <-updates:
						fn()
					default:
						more = false
					}
				}
			case <-time.After(2 * time.Millisecond):
			}
			if time.Now().After(deadline) {
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	poll("the artifacts", func() bool { return s.Workspace != nil })
	id := ""
	for _, n := range s.Workspace.Nodes {
		if n.Kind == "browser" && len(n.Tabs) < 2 {
			id = n.ID
			break
		}
	}
	s.openItem(id)
	poll("the page", func() bool {
		v := s.cast
		return v != nil && v.frame != nil && v.hasRev && v.frameRev == v.revision && v.w == v.asked.cols && v.h == v.asked.rows
	})
	time.Sleep(600 * time.Millisecond)
	poll("settled", func() bool { return true })
	r, ok := tt.Find(s.itemCard(id).Name + "'s page")
	if !ok {
		t.Fatalf("no page: %q", tt.Texts())
	}
	return s, tt, src, r, poll
}

type chromeSource struct {
	*accountSource
	ch *cardChrome
}

func (c chromeSource) OpenCast(_ string, h source.CastHandlers) source.CastLine {
	l := &chromeLine{ch: c.ch, h: h}
	go func() {
		h.OnOpen()
		h.OnMessage(map[string]any{"t": "ready", "w": 800.0, "h": 600.0, "revision": 1.0, "mobile": false})
	}()
	c.ch.onFrame(l.frame)
	return l
}

// chromeLine is the daemon's cast in brief (cast-viewer.ts, headless-chrome.ts · ensureScreencast).
type chromeLine struct {
	ch    *cardChrome
	h     source.CastHandlers
	mu    sync.Mutex
	w, hh int
	scale float64
	rev   float64
	seq   float64
}

func (l *chromeLine) frame(data string) {
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return
	}
	l.mu.Lock()
	l.seq++
	msg := map[string]any{"t": "frame", "seq": l.seq, "jpeg": raw, "meta": map[string]any{
		"revision": l.rev, "deviceWidth": float64(l.w), "deviceHeight": float64(l.hh), "displayScale": l.scale, "pageScaleFactor": 1.0,
	}}
	l.mu.Unlock()
	l.h.OnMessage(msg)
}

func (l *chromeLine) Send(m map[string]any) {
	l.mu.Lock()
	sc := l.scale
	l.mu.Unlock()
	css := func(k string) float64 { f, _ := m[k].(float64); return f / sc }
	switch m["t"] {
	case "viewport-offer":
		w, h := m["width"].(int), m["height"].(int)
		scale := 1.0
		if s, ok := m["scale"].(float64); ok {
			scale = s
		}
		l.mu.Lock()
		l.w, l.hh, l.scale = w, h, scale
		l.rev++
		rev := l.rev
		l.mu.Unlock()
		l.ch.call("Page.stopScreencast", nil)
		l.ch.call("Emulation.setDeviceMetricsOverride", map[string]any{"width": w, "height": h, "deviceScaleFactor": scale, "mobile": false, "screenWidth": w, "screenHeight": h})
		go l.h.OnMessage(map[string]any{"t": "viewport-state", "width": float64(w), "height": float64(h), "revision": rev, "mobile": false, "agentHeld": false, "transitioning": false, "owner": "self", "viewerCount": 1.0})
		l.ch.call("Page.startScreencast", map[string]any{"format": "jpeg", "quality": 60, "maxWidth": int(float64(w) * scale), "maxHeight": int(float64(h) * scale), "everyNthFrame": 1})
	case "down", "up":
		kind := "mousePressed"
		if m["t"] == "up" {
			kind = "mouseReleased"
		}
		l.ch.send("Input.dispatchMouseEvent", map[string]any{"type": kind, "x": css("x"), "y": css("y"), "button": "left", "clickCount": 1})
	case "wheel":
		l.ch.send("Input.dispatchMouseEvent", map[string]any{"type": "mouseWheel", "x": css("x"), "y": css("y"), "deltaX": 0, "deltaY": m["dy"]})
	case "text":
		l.ch.send("Input.insertText", map[string]any{"text": m["text"]})
	}
}

func (l *chromeLine) Close() { l.ch.call("Page.stopScreencast", nil) }

// cardChrome is Chrome launched as a card's (headless-chrome.ts · headlessLaunchArgs), on a throwaway profile.
type cardChrome struct {
	ws      *websocket.Conn
	mu      sync.Mutex
	next    int
	pending map[int]chan json.RawMessage
	frames  func(string)
}

func (c *cardChrome) onFrame(fn func(string)) {
	c.mu.Lock()
	c.frames = fn
	c.mu.Unlock()
}

func launchCardChrome(t *testing.T, page string) *cardChrome {
	t.Helper()
	profile := t.TempDir()
	cmd := exec.Command("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"--headless=new", "--user-data-dir="+profile, "--remote-debugging-port=0", "--window-size=1100,720",
		"--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update",
		"--disable-sync", "--disable-blink-features=AutomationControlled", "--allow-browser-signin=false",
		"--force-device-scale-factor=3", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
		"--disable-background-timer-throttling", "--use-mock-keychain", "--remote-allow-origins=*", page)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Skip("no Chrome here:", err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	port := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(stderr)
		for sc.Scan() {
			if _, rest, ok := strings.Cut(sc.Text(), "ws://127.0.0.1:"); ok {
				port <- rest[:strings.Index(rest, "/")]
			}
		}
	}()
	var pt string
	select {
	case pt = <-port:
	case <-time.After(20 * time.Second):
		t.Fatal("Chrome said no port")
	}
	var wsURL string
	for range 50 {
		if resp, err := http.Get("http://127.0.0.1:" + pt + "/json/list"); err == nil {
			body, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			var targets []struct{ Type, WebSocketDebuggerURL string }
			_ = json.Unmarshal(body, &targets)
			for _, tg := range targets {
				if tg.Type == "page" {
					wsURL = tg.WebSocketDebuggerURL
				}
			}
		}
		if wsURL != "" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	ws, err := websocket.Dial(wsURL, "", "http://127.0.0.1/")
	if err != nil {
		t.Fatal(err)
	}
	ws.MaxPayloadBytes = 256 << 20
	c := &cardChrome{ws: ws, pending: map[int]chan json.RawMessage{}}
	go c.read()
	c.call("Page.enable", nil)
	time.Sleep(time.Second)
	return c
}

func (c *cardChrome) read() {
	for {
		var raw []byte
		if err := websocket.Message.Receive(c.ws, &raw); err != nil {
			return
		}
		var m struct {
			ID     int             `json:"id"`
			Result json.RawMessage `json:"result"`
			Method string          `json:"method"`
			Params struct {
				Data      string `json:"data"`
				SessionID int    `json:"sessionId"`
			} `json:"params"`
		}
		if json.Unmarshal(raw, &m) != nil {
			continue
		}
		if m.Method == "Page.screencastFrame" {
			c.send("Page.screencastFrameAck", map[string]any{"sessionId": m.Params.SessionID})
			c.mu.Lock()
			fn := c.frames
			c.mu.Unlock()
			if fn != nil {
				fn(m.Params.Data)
			}
			continue
		}
		c.mu.Lock()
		ch := c.pending[m.ID]
		delete(c.pending, m.ID)
		c.mu.Unlock()
		if ch != nil {
			ch <- m.Result
		}
	}
}

func (c *cardChrome) call(method string, params any) json.RawMessage {
	c.mu.Lock()
	c.next++
	id := c.next
	ch := make(chan json.RawMessage, 1)
	c.pending[id] = ch
	c.mu.Unlock()
	if params == nil {
		params = map[string]any{}
	}
	b, _ := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
	if websocket.Message.Send(c.ws, string(b)) != nil {
		return nil
	}
	select {
	case r := <-ch:
		return r
	case <-time.After(20 * time.Second):
		return nil
	}
}

func (c *cardChrome) send(method string, params any) { go c.call(method, params) }

// screenshot2x is Chrome's own rendering of the page at 2x, lossless; the
// view's own metrics are put back after.
func (c *cardChrome) screenshot2x(t *testing.T, w, h int) *image.RGBA {
	c.call("Page.stopScreencast", nil)
	c.call("Emulation.setDeviceMetricsOverride", map[string]any{"width": w, "height": h, "deviceScaleFactor": 2, "mobile": false, "screenWidth": w, "screenHeight": h})
	time.Sleep(500 * time.Millisecond)
	var shot struct{ Data string }
	_ = json.Unmarshal(c.call("Page.captureScreenshot", map[string]any{"format": "png"}), &shot)
	raw, err := base64.StdEncoding.DecodeString(shot.Data)
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(fmt.Errorf("reference: %w", err))
	}
	rgba := image.NewRGBA(img.Bounds())
	for y := range img.Bounds().Dy() {
		for x := range img.Bounds().Dx() {
			rgba.Set(x, y, img.At(x, y))
		}
	}
	return rgba
}
