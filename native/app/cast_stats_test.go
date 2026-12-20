package app

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sync/atomic"
	"testing"
	"time"
)

// The meter is cast-stats-meter.ts's: input → the first frame drawn that
// ARRIVED after it; an H.264 frame's wait splits at the decoder's picture.
func TestCastMeterInputToPaintAndDecodeSplit(t *testing.T) {
	m := newCastMeter(0)
	m.frame(1, 1000, false, 10) // arrived before the input: answers nothing
	m.input(20)
	m.input(25) // a burst counts once, from its first
	m.paint(1, 30)
	m.frame(2, 3000, true, 40)
	m.decoded(2, 48)
	m.paint(2, 50)
	r := m.report(5000, "relay")
	if r == nil {
		t.Fatal("no report though frames arrived")
	}
	want := map[string]any{
		"t": "stats", "line": "relay", "codec": "h264", "frames": 2, "painted": 2, "inputs": 2,
		"inputP50": 30.0, "decodeP50": 8.0, "paintP95": 20.0, "frameKB": 2.0, "windowMs": 5000.0,
	}
	for k, v := range want {
		if r[k] != v {
			t.Errorf("%s = %v, want %v", k, r[k], v)
		}
	}
	if kbps := r["kbps"].(float64); kbps < 0.7 || kbps > 0.9 { // 4000 B over 5 s
		t.Errorf("kbps = %v", kbps)
	}
	if again := m.report(10000, "relay"); again != nil {
		t.Fatalf("a stretch with no frame reported: %v", again)
	}
}

// The meter forgets frames past castArrivalsKept, so a line that never acks cannot grow it.
func TestCastMeterArrivalsBounded(t *testing.T) {
	m := newCastMeter(0)
	for seq := 1; seq <= 500; seq++ {
		m.frame(seq, 1, false, float64(seq))
	}
	if len(m.arrivals) != castArrivalsKept || len(m.order) != castArrivalsKept {
		t.Fatalf("kept %d arrivals, %d in order", len(m.arrivals), len(m.order))
	}
}

// The Mac drops a stats message that lacks any field sanitizeCastStats
// requires: the names are read from the TS source, not copied here (the
// COOKREW_SHELL / COOKREWD_SHELL lesson).
func TestCastStatsReportHasEveryFieldTheMacRequires(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	src, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "src", "shared", "cast-stats.ts"))
	if err != nil {
		t.Fatal(err)
	}
	block := regexp.MustCompile(`(?s)const numbers = \{(.*?)\n  \}`).FindSubmatch(src)
	if block == nil {
		t.Fatal("sanitizeCastStats's required numbers not found in cast-stats.ts")
	}
	names := regexp.MustCompile(`(\w+): bounded\(msg\.(\w+)`).FindAllSubmatch(block[1], -1)
	if len(names) < 10 {
		t.Fatalf("read only %d required fields", len(names))
	}
	m := newCastMeter(0)
	m.frame(1, 10, false, 1)
	r := m.report(5000, "port")
	for _, n := range names {
		name := string(n[2])
		v, ok := r[name]
		if !ok {
			t.Errorf("the report lacks %q: the Mac would drop it", name)
			continue
		}
		switch v.(type) {
		case int, float64:
		default:
			t.Errorf("%q is %T, not a number", name, v)
		}
	}
	lines := regexp.MustCompile(`CAST_LINES = \[([^\]]*)\]`).FindSubmatch(src)
	for _, line := range []string{"relay", "port", "link", "stun", "turn"} {
		if lines == nil || !bytes.Contains(lines[1], []byte("'"+line+"'")) {
			t.Errorf("line %q is not one of CAST_LINES", line)
		}
	}
	if !bytes.Contains(src, []byte("CAST_STATS_TYPE = 'stats'")) {
		t.Error("CAST_STATS_TYPE is no longer 'stats'")
	}
}

// Wired: a cast that gets frames and input sends its numbers on the line by itself.
func TestCastSendsItsStatsOnTheLine(t *testing.T) {
	prev := castStatsEvery
	castStatsEvery = 30
	t.Cleanup(func() { castStatsEvery = prev })
	s, _ := nativeStore(t, "https://docs.example/start", nil)
	src := &castCookieSource{cookieSource: s.src.(*cookieSource)}
	s.src = src
	s.update = func(fn func()) { fn() }
	v := s.openCast("c1", "", nil)
	t.Cleanup(s.closeCast)
	var b bytes.Buffer
	if err := jpeg.Encode(&b, image.NewRGBA(image.Rect(0, 0, 64, 48)), nil); err != nil {
		t.Fatal(err)
	}
	src.h.OnOpen()
	src.h.OnMessage(map[string]any{"t": "ready", "w": 64.0, "h": 48.0, "revision": 1.0})
	src.h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "jpeg": b.Bytes(), "revision": 1.0})
	v.send(map[string]any{"t": "key", "key": "a"}, false)
	src.h.OnMessage(map[string]any{"t": "frame", "seq": 2.0, "jpeg": b.Bytes(), "revision": 1.0})
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		src.mu.Lock()
		for _, m := range src.sent {
			if m["t"] == "stats" {
				src.mu.Unlock()
				if m["line"] != "port" || m["codec"] != "jpeg" || m["frames"] != 2 || m["inputs"] != 1 {
					t.Fatalf("stats: %v", m)
				}
				return
			}
		}
		src.mu.Unlock()
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("no stats on the line")
}

// viaLine is a remote line whose session rides what it says.
type viaLine string

func (viaLine) Remote() bool  { return true }
func (v viaLine) Via() string { return string(v) }

// A report names the line by what carries the session now.
func TestCastStatsLineNamesTheDirectLink(t *testing.T) {
	for via, want := range map[string]string{"": "relay", "192.168.1.20": "link", "100.101.102.103": "link", "direct:stun": "stun", "turn:node-1": "turn", "unknown": "relay"} {
		if got := castStatsLine(viaLine(via)); got != want {
			t.Errorf("via %q is line %q, want %q", via, got, want)
		}
	}
	if got := castStatsLine(struct{}{}); got != "port" {
		t.Errorf("a local line is %q", got)
	}
}

// movingLine is a remote line whose session's line can change.
type movingLine struct{ via atomic.Value }

func (*movingLine) Remote() bool  { return true }
func (m *movingLine) Via() string { return m.via.Load().(string) }

// A view is opened again once its session has moved to the other kind of line and stayed; a flap is not followed.
func TestCastViewFollowsItsLine(t *testing.T) {
	line := &movingLine{}
	line.via.Store("")
	var reopened atomic.Int32
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() {
		followCastLine(ctx, line, 20*time.Millisecond, func() { reopened.Add(1) })
		close(done)
	}()
	time.Sleep(100 * time.Millisecond)
	if reopened.Load() != 0 {
		t.Fatal("reopened on the same line")
	}
	line.via.Store("192.168.1.20")
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("the move was not followed")
	}
	if reopened.Load() != 1 {
		t.Fatalf("reopened %d times", reopened.Load())
	}
	// A local line is never followed.
	followCastLine(ctx, struct{}{}, time.Millisecond, func() { t.Error("a local line was reopened") })
}
