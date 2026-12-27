package shell

import (
	"fmt"
	"strings"
	"sync"
)

// A LIVE VIEW AS H.264, ENCODED BY THE APP (`$shell:h264`).
//
// The Electron build encodes in a hidden page's WebCodecs
// (src/shared/cast-encoder-script.ts); under the native app cookrewd has no
// page, so its viewers all fell back to JPEG. This is the same encoder on the
// system's own codec (VideoToolbox on a Mac, h264_darwin.go), with the same
// words, so the daemon's cast-encoder.ts drives either one:
//
//	{op: "supported", codec, width, height}        → {supported}
//	{op: "open", id, codec, bitrate, framerate}    → {ok}
//	{op: "encode", id, bytes, key, timestamp, width, height, region?} → {data, key, hardware} | {data: null}
//	{op: "encode", id, stream: {rect, maxSide}, key, timestamp, width, height}
//	                                               → {data, key, hardware, seq} | {data: null, gone}
//	{op: "rate", id, bitrate, framerate}           → {ok}   (the line got slower or faster)
//	{op: "close", id}                              → {ok}
//
// A picture is the screencast's JPEG drawn unscaled at the top left of a
// canvas of width x height (even), the rest keeping its last pixels; a region
// ({source:[x,y,w,h], dest:[x,y,w,h], skipSame}) draws one rect of the JPEG
// into one rect of the canvas. Output is Annex B, a key frame carrying its own
// SPS and PPS, one access unit per call: what the phone's decoder is given.
//
// With `stream` in the place of `bytes` the picture is the newest of a region this app streams
// (stream_held.go), drawn to width x height when that is another size. `gone` says why there is none
// (the screen locked, the stream ended): no fault of the encoder's.

// H264Region is one rect of the source drawn into one rect of the canvas.
type H264Region struct {
	Source, Dest [4]float64
	SkipSame     bool
}

// h264Session is one viewer's encoder.
type h264Session interface {
	// Encode is one picture in, one access unit out; nil data when there is
	// nothing to send (a region that did not change).
	Encode(jpeg []byte, key bool, timestamp int64, w, h int, region *H264Region) (data []byte, isKey bool, err error)
	// EncodeHeld is Encode of a picture still in its stream's memory, filling w x h.
	EncodeHeld(p heldPicture, key bool, timestamp int64, w, h int) (data []byte, isKey bool, err error)
	// Rate changes what the encoder aims for, on the next picture.
	Rate(bitrate, framerate int)
	// Hardware says whether the system's hardware encoder is doing the work.
	Hardware() bool
	Close()
}

// H264Profile is the profile a codec string names: avc1.PPCCLL.
func H264Profile(codec string) (string, bool) {
	c := strings.ToLower(codec)
	if len(c) != 11 || !strings.HasPrefix(c, "avc1.") {
		return "", false
	}
	switch c[5:7] {
	case "42":
		return "baseline", true
	case "4d":
		return "main", true
	case "64":
		return "high", true
	}
	return "", false
}

// h264MaxSessions bounds the app's encoders whatever the daemon asks:
// cast-encoder.ts caps its own at CAST_ENCODER_MAX_SESSIONS (4), and the
// hardware runs out of sessions not far above that.
const h264MaxSessions = 8

// h264MaxSide is the largest canvas side the app encodes: H.264 level 5.2 at
// most, and a picture of a whole 5K display fitted down long before this.
const h264MaxSide = 4096

type h264Entry struct {
	mu sync.Mutex
	s  h264Session
}

type h264Sessions struct {
	mu   sync.Mutex
	open map[string]*h264Entry
}

func (r *h264Sessions) get(id string) *h264Entry {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.open[id]
}

// h264 answers `$shell:h264`.
func (b *Bridge) h264(arg any) (any, error) {
	m, _ := arg.(map[string]any)
	r := &b.h264s
	switch op := str(m["op"]); op {
	case "supported":
		profile, ok := H264Profile(str(m["codec"]))
		w, h := num(m["width"], 0), num(m["height"], 0)
		if !ok || w < 2 || h < 2 || w > h264MaxSide || h > h264MaxSide {
			return map[string]any{"supported": false}, nil
		}
		return map[string]any{"supported": h264Supported(profile, even(w), even(h))}, nil
	case "open":
		id := str(m["id"])
		profile, ok := H264Profile(str(m["codec"]))
		if id == "" || !ok {
			return nil, fmt.Errorf("shell: an encoder needs an id and an H.264 codec")
		}
		s, err := newH264(profile, num(m["bitrate"], 2_000_000), num(m["framerate"], 30))
		if err != nil {
			return nil, err
		}
		r.mu.Lock()
		if r.open == nil {
			r.open = map[string]*h264Entry{}
		}
		old := r.open[id]
		if old == nil && len(r.open) >= h264MaxSessions {
			r.mu.Unlock()
			s.Close()
			return nil, fmt.Errorf("shell: %d encoders are open already", h264MaxSessions)
		}
		r.open[id] = &h264Entry{s: s}
		r.mu.Unlock()
		if old != nil {
			old.mu.Lock()
			old.s.Close()
			old.mu.Unlock()
		}
		return map[string]any{"ok": true, "hardware": s.Hardware()}, nil
	case "encode":
		e := r.get(str(m["id"]))
		if e == nil {
			return nil, fmt.Errorf("This encoder is not open.")
		}
		w, h := even(num(m["width"], 0)), even(num(m["height"], 0))
		if w < 2 || h < 2 || w > h264MaxSide || h > h264MaxSide {
			return nil, fmt.Errorf("no picture of %dx%d is encoded", w, h)
		}
		if named, ok := m["stream"].(map[string]any); ok {
			return b.encodeNamed(e, str(m["id"]), named, m["key"] == true, int64(dec(m["timestamp"])), w, h)
		}
		src, _ := m["bytes"].([]byte)
		if len(src) == 0 {
			return nil, fmt.Errorf("the picture to encode is empty")
		}
		var region *H264Region
		if rg, ok := m["region"].(map[string]any); ok {
			region = &H264Region{SkipSame: rg["skipSame"] == true}
			if !rect4(rg["source"], &region.Source) || !rect4(rg["dest"], &region.Dest) {
				return nil, fmt.Errorf("a region needs a source and a dest rect")
			}
		}
		e.mu.Lock()
		defer e.mu.Unlock()
		if r.get(str(m["id"])) != e {
			return map[string]any{"data": nil}, nil // closed while this waited
		}
		data, key, err := e.s.Encode(src, m["key"] == true, int64(dec(m["timestamp"])), w, h, region)
		if err != nil {
			return nil, err
		}
		if len(data) == 0 {
			return map[string]any{"data": nil}, nil
		}
		return map[string]any{"data": data, "key": key, "hardware": e.s.Hardware()}, nil
	case "rate":
		e := r.get(str(m["id"]))
		if e == nil {
			return nil, fmt.Errorf("This encoder is not open.")
		}
		e.mu.Lock()
		e.s.Rate(num(m["bitrate"], 0), num(m["framerate"], 0))
		e.mu.Unlock()
		return map[string]any{"ok": true}, nil
	case "close":
		id := str(m["id"])
		r.mu.Lock()
		e := r.open[id]
		delete(r.open, id)
		r.mu.Unlock()
		if e != nil {
			e.mu.Lock()
			e.s.Close()
			e.mu.Unlock()
		}
		return map[string]any{"ok": true}, nil
	default:
		return nil, fmt.Errorf("shell: no h264 op %q", op)
	}
}

// encodeNamed is the "encode" of a picture named, not sent.
func (b *Bridge) encodeNamed(e *h264Entry, id string, named map[string]any, key bool, ts int64, w, h int) (any, error) {
	req, err := streamRequest(named)
	if err != nil {
		return nil, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if b.h264s.get(id) != e {
		return map[string]any{"data": nil}, nil // closed while this waited
	}
	// Taken when its turn comes, not before: it is the newest then.
	p, _, err := b.streams.hold(req)
	if err != nil {
		if isUnavailable(err) {
			return map[string]any{"data": nil, "gone": strings.TrimPrefix(err.Error(), StreamUnavailable)}, nil
		}
		return nil, err
	}
	defer p.Release()
	data, isKey, err := e.s.EncodeHeld(p, key, ts, w, h)
	if err != nil {
		return nil, err
	}
	if len(data) == 0 {
		return map[string]any{"data": nil, "seq": p.Seq}, nil
	}
	return map[string]any{"data": data, "key": isKey, "hardware": e.s.Hardware(), "seq": p.Seq}, nil
}

// h264Open is how many encoders the app holds now (tests).
func (b *Bridge) h264Open() int {
	b.h264s.mu.Lock()
	defer b.h264s.mu.Unlock()
	return len(b.h264s.open)
}

// even is 4:2:0's size: an odd last row or column is dropped.
func even(v int) int {
	if v < 2 {
		return v
	}
	return v - v%2
}

func rect4(v any, out *[4]float64) bool {
	list, ok := v.([]any)
	if !ok || len(list) != 4 {
		return false
	}
	for i, x := range list {
		f, ok := x.(float64)
		if !ok {
			return false
		}
		out[i] = f
	}
	return true
}
