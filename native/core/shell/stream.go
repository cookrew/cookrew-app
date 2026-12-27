package shell

import (
	"fmt"
	"math"
	"strings"
	"sync"
	"time"
)

// A SCREEN WATCHED, NOT SAMPLED (`$shell:stream`).
//
// The daemon's desk card took each frame with a screencapture process: a
// whole Retina screen written to a file as JPEG, read, decoded and fitted,
// about 135 ms of capture alone, so watching ran at 1-4 frames a second. Here
// the system streams the region instead (ScreenCaptureKit on a Mac,
// stream_darwin.go): fitted on the GPU to the size asked for, and only frames
// in which something changed. The daemon asks for the newest one:
//
//	{op: "frame", rect: {x, y, width, height}, maxSide, quality, since?}
//	  → {jpeg, seq, width, height}   a picture newer than `since`
//	  → {same: true, seq}            nothing new since `since`
//	{op: "frame", named: true, …}    → {named: true, stream, seq, width, height}, or same: the picture stays
//	                                   here, for an encoder of this app ($shell:h264, `stream`)
//	{op: "prove", rect, maxSide}     → {ok, db}: is it the same picture both ways (stream_held.go)
//	{op: "stop"}                     → {ok}
//
// A region nobody asked for in StreamIdle stops by itself (a recording
// indicator must not outlive the viewer). Whatever it cannot do it says with
// StreamUnavailable's prefix, and the daemon goes back to screencapture: a
// locked screen (ScreenCaptureKit sees no display then, and remote unlock
// needs the lock screen), no Screen Recording grant (asked for nowhere here:
// no prompt), a Mac older than 12.3.
const StreamUnavailable = "stream-unavailable: "

// StreamIdle is how long a stream outlives the last ask for a frame.
const StreamIdle = 3 * time.Second

// StreamFPS is the most frames a second the system is asked to deliver.
const StreamFPS = 30

// streamMax is how many regions are streamed at once: a desk card each.
const streamMax = 4

// StreamRequest is one ask for the newest frame of a region.
type StreamRequest struct {
	Rect    Rect // global points
	MaxSide int  // long side of the picture, pixels
	Quality int  // JPEG
	Since   uint64
	Named   bool // its name is enough: no JPEG is made
}

// StreamFrame is one answer: Same, or a JPEG newer than Since.
type StreamFrame struct {
	JPEG          []byte
	Seq           uint64
	Width, Height int
	Same          bool
	Named         bool   // no JPEG: it was asked for by name, and this stream can hand it to an encoder
	Stream        uint64 // which stream of this run of the app gave it
}

// screenStream is one region's stream on the platform (stream_darwin.go, stream_other.go).
type screenStream interface {
	// Frame answers req, starting the stream on its first ask.
	Frame(req StreamRequest) (StreamFrame, error)
	Stop()
}

type streamEntry struct {
	mu   sync.Mutex // one ask of a region at a time
	s    screenStream
	id   uint64
	last time.Time
}

type streams struct {
	mu    sync.Mutex
	open  map[string]*streamEntry
	began uint64 // how many streams there have been
	sweep *time.Timer
	// now is the clock, idleAfter the idle time (tests; StreamIdle when 0).
	now       func() time.Time
	idleAfter time.Duration
}

func (st *streams) idleTime() time.Duration {
	if st.idleAfter > 0 {
		return st.idleAfter
	}
	return StreamIdle
}

func (st *streams) clock() time.Time {
	if st.now != nil {
		return st.now()
	}
	return time.Now()
}

// streamKey is the region and its picture size: another of either is another stream.
func streamKey(req StreamRequest) string {
	r := req.Rect
	return fmt.Sprintf("%d,%d,%d,%d@%d", int(math.Round(r.X)), int(math.Round(r.Y)), int(math.Round(r.W)), int(math.Round(r.H)), req.MaxSide)
}

// frame answers one ask, starting the region's stream on its first.
func (st *streams) frame(req StreamRequest, open func(StreamRequest) (screenStream, error)) (StreamFrame, error) {
	key := streamKey(req)
	st.mu.Lock()
	if st.open == nil {
		st.open = map[string]*streamEntry{}
	}
	e := st.open[key]
	if e == nil {
		if len(st.open) >= streamMax {
			st.mu.Unlock()
			return StreamFrame{}, fmt.Errorf("%s%d regions are streamed already", StreamUnavailable, streamMax)
		}
		st.began++
		e = &streamEntry{id: st.began}
		st.open[key] = e
	}
	e.last = st.clock()
	if st.sweep == nil {
		st.sweep = time.AfterFunc(st.idleTime(), st.idle)
	}
	st.mu.Unlock()

	e.mu.Lock()
	if e.s == nil {
		s, err := open(req)
		if err != nil {
			e.mu.Unlock()
			st.drop(key, e)
			return StreamFrame{}, err
		}
		e.s = s
	}
	f, err := e.s.Frame(req)
	f.Stream = e.id
	e.mu.Unlock()
	if err != nil {
		// A stream that failed (the screen locked under it, the grant taken
		// away, the system ended it) is ended now: the next ask starts afresh.
		st.drop(key, e)
	}
	return f, err
}

// hold keeps the newest picture of a region streamed now, for an encoder. A region nobody streams,
// or a stream that cannot hand its picture over, is refused as unavailable.
func (st *streams) hold(req StreamRequest) (heldPicture, pictureHolder, error) {
	key := streamKey(req)
	st.mu.Lock()
	e := st.open[key]
	if e != nil {
		e.last = st.clock()
	}
	st.mu.Unlock()
	if e == nil {
		return heldPicture{}, nil, unavailable("the region is not streamed")
	}
	e.mu.Lock()
	holder, ok := e.s.(pictureHolder)
	if !ok {
		e.mu.Unlock()
		return heldPicture{}, nil, unavailable("this stream keeps its pictures to itself")
	}
	p, err := holder.Hold()
	e.mu.Unlock()
	if err != nil {
		st.drop(key, e)
	}
	return p, holder, err
}

// drop ends one region's stream, if it is still the one asked about.
func (st *streams) drop(key string, e *streamEntry) {
	st.mu.Lock()
	if st.open[key] == e {
		delete(st.open, key)
	}
	st.mu.Unlock()
	e.mu.Lock()
	s := e.s
	e.s = nil
	e.mu.Unlock()
	if s != nil {
		s.Stop()
	}
}

// idle stops the regions nobody asked for in StreamIdle, and looks again while any is left.
func (st *streams) idle() {
	now := st.clock()
	st.mu.Lock()
	st.sweep = nil
	var quiet []string
	for key, e := range st.open {
		if now.Sub(e.last) >= st.idleTime() {
			quiet = append(quiet, key)
		}
	}
	entries := make([]*streamEntry, len(quiet))
	for i, key := range quiet {
		entries[i] = st.open[key]
	}
	if len(st.open) > len(quiet) {
		st.sweep = time.AfterFunc(st.idleTime()/3, st.idle)
	}
	st.mu.Unlock()
	for i, key := range quiet {
		st.drop(key, entries[i])
	}
}

func (st *streams) stopAll() {
	st.mu.Lock()
	open := st.open
	st.open = nil
	if st.sweep != nil {
		st.sweep.Stop()
		st.sweep = nil
	}
	st.mu.Unlock()
	for _, e := range open {
		e.mu.Lock()
		if e.s != nil {
			e.s.Stop()
			e.s = nil
		}
		e.mu.Unlock()
	}
}

// running is how many regions are streamed now (tests).
func (st *streams) running() int {
	st.mu.Lock()
	defer st.mu.Unlock()
	return len(st.open)
}

// stream answers `$shell:stream`.
func (b *Bridge) stream(arg any) (any, error) {
	m, _ := arg.(map[string]any)
	switch op := str(m["op"]); op {
	case "prove":
		req, err := streamRequest(m)
		if err != nil {
			return nil, err
		}
		db, err := b.streams.prove(req)
		if err != nil {
			return nil, err
		}
		return map[string]any{"ok": db >= heldAlikeDB, "db": db}, nil
	case "frame":
		req, err := streamRequest(m)
		if err != nil {
			return nil, err
		}
		req.Named = m["named"] == true
		open := b.openStream
		if open == nil {
			open = openScreenStream
		}
		f, err := b.streams.frame(req, open)
		if err != nil {
			return nil, err
		}
		if f.Same {
			return map[string]any{"same": true, "seq": f.Seq}, nil
		}
		if f.Named {
			return map[string]any{"named": true, "stream": f.Stream, "seq": f.Seq, "width": f.Width, "height": f.Height}, nil
		}
		return map[string]any{"jpeg": f.JPEG, "seq": f.Seq, "width": f.Width, "height": f.Height}, nil
	case "stop":
		b.streams.stopAll()
		return map[string]any{"ok": true}, nil
	default:
		return nil, fmt.Errorf("shell: no stream op %q", op)
	}
}

// streamRequest is a region, its picture's size and quality as an ask says them.
func streamRequest(m map[string]any) (StreamRequest, error) {
	r, _ := m["rect"].(map[string]any)
	req := StreamRequest{
		Rect:    Rect{X: dec(r["x"]), Y: dec(r["y"]), W: dec(r["width"]), H: dec(r["height"])},
		MaxSide: max(16, min(h264MaxSide, num(m["maxSide"], 1920))),
		Quality: max(1, min(100, num(m["quality"], 70))),
		Since:   uint64(max(0, dec(m["since"]))),
	}
	if req.Rect.W < 1 || req.Rect.H < 1 {
		return StreamRequest{}, fmt.Errorf("no area to stream")
	}
	return req, nil
}

// fitSize is the picture a region of w x h points at `scale` pixels a point
// is streamed at: its own pixels, fitted to maxSide, even (H.264's 4:2:0).
func fitSize(w, h, scale float64, maxSide int) (int, int) {
	pw, ph := w*scale, h*scale
	if long := max(pw, ph); long > float64(maxSide) {
		k := float64(maxSide) / long
		pw, ph = pw*k, ph*k
	}
	return max(2, even(round(pw))), max(2, even(round(ph)))
}

// unavailable is an error the daemon reads as "use screencapture".
func unavailable(why string) error { return fmt.Errorf("%s%s", StreamUnavailable, why) }

// isUnavailable says whether err is one (tests, and the app's own callers).
func isUnavailable(err error) bool {
	return err != nil && strings.HasPrefix(err.Error(), StreamUnavailable)
}
