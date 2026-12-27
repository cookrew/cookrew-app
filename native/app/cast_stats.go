package app

import (
	"context"
	"math"
	"sort"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/rtcplane"
)

// A LIVE VIEW'S NUMBERS, KEPT IN THE APP (src/renderer/src/cast-stats-meter.ts,
// src/shared/cast-stats.ts). The React console reported these every 5 s and the
// Mac wrote them to ~/.cookrew/logs/cast-stats.jsonl beside what it sent
// (cast-stats-log.ts). The native app never did, so from 12-08 — when phones
// moved to it and the console to wasm — no live view was measured at all, and
// 0.8.142's VideoToolbox H.264 had no numbers (native/REMOTE-BROWSER.md).
//
// Same shape and same rules as the React meter: a frame's arrival, its picture
// out of the H.264 decoder, its draw (or pass-over, the line's receipt), and
// the viewer's input; "input to paint" is from an input to the first frame
// drawn that ARRIVED after it, one sample per input a frame answered.
// Numbers only: no page, no URL, nothing typed. Safe from any goroutine.

// castStatsEvery is how often a watching view reports, in ms
// (CAST_STATS_EVERY_MS); a var so a test need not wait five seconds.
var castStatsEvery = 5000

// castArrivalsKept bounds the frames remembered between arrival and draw.
const castArrivalsKept = 64

type castMeter struct {
	mu          sync.Mutex
	since       float64
	frames      int
	bytes       int
	painted     int
	arrivals    map[int]float64
	order       []int // arrival order, to forget the oldest
	decodedAt   map[int]float64
	decodeWaits []float64
	paintWaits  []float64
	inputWaits  []float64
	inputs      int
	pendingAt   float64 // the input still waiting for a frame that arrived after it; <0 none
	h264        bool
	waiting     int // chunks waiting for the decoder now
	backlog     int // the most that waited in this stretch, and the longest one did, ms
	backlogMs   float64
	drawn       []float64 // when pictures were drawn, the last castDrawnFor of them (now)
	dpr, scale  float64   // the window's pixels to a point, and the scale last asked (cast.go · offer)
}

func newCastMeter(now float64) *castMeter {
	return &castMeter{since: now, arrivals: map[int]float64{}, decodedAt: map[int]float64{}, pendingAt: -1, dpr: 1, scale: 1}
}

// sharpness: the view offered its size at this scale, on a window of dpr pixels to a point.
func (m *castMeter) sharpness(dpr, scale float64) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.dpr, m.scale = max(1, dpr), scale
}

// frame: one frame (a JPEG, or an H.264 chunk) arrived.
func (m *castMeter) frame(seq, bytes int, video bool, at float64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.frames++
	m.bytes += max(0, bytes)
	if video {
		m.h264 = true
	}
	if _, seen := m.arrivals[seq]; !seen {
		m.order = append(m.order, seq)
	}
	m.arrivals[seq] = at
	for len(m.arrivals) > castArrivalsKept && len(m.order) > 0 {
		delete(m.arrivals, m.order[0])
		delete(m.decodedAt, m.order[0])
		m.order = m.order[1:]
	}
}

// queued: a chunk joined those waiting for the decoder; the one it is busy with waits no more.
func (m *castMeter) queued() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.waiting++
}

// dequeued: the decoder took one, which had waited this long.
func (m *castMeter) dequeued(waited float64) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.waiting = max(0, m.waiting-1)
	m.backlog = max(m.backlog, m.waiting) // those it left behind
	m.backlogMs = max(m.backlogMs, waited)
}

// emptied: the chunks that waited are done with, their decoder let go.
func (m *castMeter) emptied() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.waiting = 0
}

// decoded: an H.264 chunk's picture came out of the decoder.
func (m *castMeter) decoded(seq int, at float64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	arrived, ok := m.arrivals[seq]
	if !ok {
		return
	}
	m.decodedAt[seq] = at
	m.decodeWaits = append(m.decodeWaits, at-arrived)
}

// paint: the window drew the frame, or it was passed over (the web view draws the page). A frame
// counts once, however often it is drawn; one a newer frame replaced before it was drawn never does.
func (m *castMeter) paint(seq int, at float64) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	arrived, ok := m.arrivals[seq]
	if !ok {
		return
	}
	from := arrived
	if d, ok := m.decodedAt[seq]; ok {
		from = d
	}
	delete(m.arrivals, seq)
	delete(m.decodedAt, seq)
	m.painted++
	m.drawn = append(m.lately(at), at)
	m.paintWaits = append(m.paintWaits, at-from)
	if m.pendingAt >= 0 && arrived >= m.pendingAt {
		m.inputWaits = append(m.inputWaits, at-m.pendingAt)
		m.pendingAt = -1
	}
}

// castDrawnFor is the stretch "pictures a second, now" is counted over, in ms.
const castDrawnFor = 2000

func (m *castMeter) lately(at float64) []float64 {
	i := 0
	for i < len(m.drawn) && at-m.drawn[i] >= castDrawnFor {
		i++
	}
	return m.drawn[i:]
}

// now is how the pictures come, and how many were drawn a second lately.
func (m *castMeter) now(at float64) (h264 bool, fps float64) {
	if m == nil {
		return false, 0
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.h264, float64(len(m.lately(at))) * 1000 / castDrawnFor
}

// input: the viewer's own input went out on the line.
func (m *castMeter) input(at float64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.inputs++
	if m.pendingAt < 0 {
		m.pendingAt = at
	}
}

// castPercentile is cast-stats-meter.ts · percentile (nearest rank, rounded).
func castPercentile(values []float64, p float64) float64 {
	if len(values) == 0 {
		return 0
	}
	sorted := append([]float64(nil), values...)
	sort.Float64s(sorted)
	i := int(math.Ceil(p/100*float64(len(sorted)))) - 1
	i = max(0, min(len(sorted)-1, i))
	return math.Round(sorted[i])
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }

// report is the stretch since the last one as the Mac takes it
// (sanitizeCastStats), then a fresh stretch; nil when no frame arrived in it.
func (m *castMeter) report(now float64, line string) map[string]any {
	m.mu.Lock()
	defer m.mu.Unlock()
	windowMs := math.Max(1, now-m.since)
	var out map[string]any
	if m.frames > 0 {
		codec := "jpeg"
		if m.h264 {
			codec = "h264"
		}
		kb := float64(m.bytes) / 1024
		out = map[string]any{
			"t":                   "stats",
			"line":                line,
			"codec":               codec,
			"windowMs":            math.Round(windowMs),
			"frames":              m.frames,
			"painted":             m.painted,
			"kbps":                round1(kb / (windowMs / 1000)),
			"frameKB":             round1(kb / float64(m.frames)),
			"paintP50":            castPercentile(m.paintWaits, 50),
			"paintP95":            castPercentile(m.paintWaits, 95),
			"decodeP50":           castPercentile(m.decodeWaits, 50),
			"decodeP95":           castPercentile(m.decodeWaits, 95),
			"decodeBacklogMs":     math.Round(m.backlogMs),
			"decodeBacklogFrames": m.backlog,
			"inputP50":            castPercentile(m.inputWaits, 50),
			"inputP95":            castPercentile(m.inputWaits, 95),
			"inputs":              m.inputs,
			"dpr":                 m.dpr,
			"scale":               m.scale,
		}
	}
	m.since = now
	m.frames, m.bytes, m.painted, m.inputs = 0, 0, 0, 0
	m.backlog, m.backlogMs = 0, 0
	m.decodeWaits, m.paintWaits, m.inputWaits = nil, nil, nil
	// Arrivals and a pending input carry over: a frame drawn after the report
	// still answers what came before it (as the React meter keeps them).
	return out
}

// castStatsLine names the line as cast-stats.ts · CAST_LINES does: this Mac's
// own daemon port, or a line across the relay's bridge, by what carries its
// session now (the direct link on the LAN or tailnet, a public pair, the
// node's TURN, the relay).
func castStatsLine(line any) string {
	if r, ok := line.(interface{ Remote() bool }); !ok || !r.Remote() {
		return "port"
	}
	if v, ok := line.(interface{ Via() string }); ok {
		switch rtcplane.Classify(v.Via()) {
		case rtcplane.LAN, rtcplane.Tailnet:
			return "link"
		case rtcplane.STUN:
			return "stun"
		case rtcplane.TURN:
			return "turn"
		}
	}
	return "relay"
}

// msgBytes is how big a frame message's picture was on the line.
func msgBytes(m map[string]any) int {
	for _, key := range []string{"jpeg", "h264"} {
		if b, ok := m[key].([]byte); ok {
			return len(b)
		}
	}
	if s, ok := m["data"].(string); ok {
		return len(s) * 3 / 4
	}
	return 0
}

// castLineLook is how often a view looks at which line carries it.
const castLineLook = time.Second

// followCastLine calls reopen once when the view's session has moved between
// the relay and a direct line, and stayed there for two looks: the Mac chooses
// a view's rate when it opens (browser-cast.ts · relayed), so a view opened
// before the move would keep the other line's. A view on this Mac's own port
// never moves.
func followCastLine(ctx context.Context, line any, every time.Duration, reopen func()) {
	// The node's TURN is a relay to the Mac too (rtc-peer.ts · dialOn): the same rate.
	slow := func(name string) bool { return name == "relay" || name == "turn" }
	was := castStatsLine(line)
	if was == "port" {
		return
	}
	tick := time.NewTicker(every)
	defer tick.Stop()
	for moved := 0; ; {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if slow(castStatsLine(line)) == slow(was) {
				moved = 0
				continue
			}
			if moved++; moved < 2 {
				continue
			}
			reopen()
			return
		}
	}
}
