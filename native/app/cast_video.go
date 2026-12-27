package app

import (
	"image"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/h264dec"
)

// A LINE'S H.264 (src/shared/cast-video.ts), as the console's
// cast-video-decoder.ts takes it: a view on a line that crosses the relay
// says it can decode ({t: codecs, h264: true}), the Mac answers {t: video,
// codec} and sends `vframe` chunks from then on. Every chunk is acknowledged
// on arrival, before it is decoded (vack: the Mac paces by the line, not by the
// decoder), and that is all it is told of it: no `painted` (cast.go · receipt). A chunk
// after a gap, or a delta with no key before it, breaks the chain: the Mac is
// asked for a key frame (vkey), again only after castVideoKeyReask. A decoder
// that keeps failing gives up, and the view says it takes JPEG again.
//
// Before this the native app never said it could, so a phone on the native
// app was sent JPEG alone (12-19, remote desk at Alma's level).

const (
	castVideoKeyReask    = 2 * time.Second // VIDEO_KEY_REASK_MS
	castVideoGiveUpAfter = 3               // VIDEO_GIVE_UP_AFTER
)

// newCastDecoder makes a view's decoder; a var so a test can watch one with its own. A view takes
// it once, as it opens (castDecoderFor): its goroutines make decoders with the view's own.
var newCastDecoder = h264dec.New

// castDecoderFor is the decoder maker of a view that opens: the var as it stands, or what the view
// it stands for opened with.
func castDecoderFor(prev *castView) func() (h264dec.Decoder, error) {
	if prev != nil && prev.decoder != nil {
		return prev.decoder
	}
	return newCastDecoder
}

// castVideo runs on a goroutine of its own (enqueue), never the UI's.
type castVideo struct {
	newDecoder func() (h264dec.Decoder, error)
	send       func(map[string]any)
	now        func() time.Time

	mu       sync.Mutex // push on the decoder's goroutine, close from the view's too
	dec      h264dec.Decoder
	expected int
	broken   bool
	askedAt  time.Time
	failures int
	gaveUp   bool
	closed   bool

	// Chunks wait here for the decoder, off the line's goroutine: what waits is known (cast_stats.go),
	// and a decoder that never answers holds up nothing else. A full queue holds the line, as the
	// decoder did itself: acknowledged only as its turn comes, a chunk keeps the Mac at its speed.
	queue chan queuedChunk
	done  chan struct{}
	start sync.Once
	stop  sync.Once
}

type queuedChunk struct {
	m  map[string]any
	at float64 // when it came, ms
}

// castVideoQueue bounds the chunks waiting for the decoder.
const castVideoQueue = 32

func newCastVideo(decoder func() (h264dec.Decoder, error), send func(map[string]any)) *castVideo {
	return &castVideo{newDecoder: decoder, send: send, now: time.Now, broken: true,
		queue: make(chan queuedChunk, castVideoQueue), done: make(chan struct{})}
}

// enqueue hands a chunk to the decoder's own goroutine, which takes them in order with each.
func (cv *castVideo) enqueue(q queuedChunk, each func(queuedChunk)) {
	cv.start.Do(func() {
		go func() {
			for {
				select {
				case <-cv.done:
					return
				case q := <-cv.queue:
					each(q)
				}
			}
		}()
	})
	select {
	case cv.queue <- q:
	case <-cv.done:
	}
}

// castVideoWanted says whether a view on this line asks for H.264.
func castVideoWanted(line any) bool { return castVideoLine(line) && h264dec.Available() }

// castVideoLine is a line that crosses a network.
func castVideoLine(line any) bool {
	r, ok := line.(interface{ Remote() bool })
	return ok && r.Remote()
}

// push takes one `vframe`; the picture it made, or nil.
func (cv *castVideo) push(m map[string]any) *image.RGBA {
	n, _ := num(m, "n")
	cv.mu.Lock()
	defer cv.mu.Unlock()
	if cv.closed || n <= 0 {
		return nil
	}
	cv.send(map[string]any{"t": "vack", "n": int(n)})
	if int(n) < cv.expected {
		return nil // already behind us: acknowledged, not decoded
	}
	gap := cv.expected != 0 && int(n) != cv.expected
	cv.expected = int(n) + 1
	key, _ := m["key"].(bool)
	if key {
		cv.broken = false
		cv.askedAt = time.Time{}
	} else if cv.broken || gap {
		cv.breakChain()
		return nil
	}
	au, _ := m["h264"].([]byte)
	if len(au) == 0 {
		cv.breakChain()
		return nil
	}
	if cv.dec == nil {
		d, err := cv.newDecoder()
		if err != nil {
			cv.failed()
			return nil
		}
		cv.dec = d
	}
	img, err := cv.dec.Decode(au)
	if err != nil {
		cv.failed()
		return nil
	}
	if img != nil {
		cv.failures = 0
	}
	return img
}

// failed: the decoder is done with, the chain starts again at a key frame, or the view gives up.
func (cv *castVideo) failed() {
	cv.drop()
	cv.failures++
	if cv.failures >= castVideoGiveUpAfter && !cv.gaveUp {
		cv.gaveUp = true
		cv.closed = true
		cv.drop()
		cv.send(map[string]any{"t": "codecs", "h264": false})
		return
	}
	cv.breakChain()
}

func (cv *castVideo) breakChain() {
	cv.drop()
	cv.broken = true
	now := cv.now()
	if cv.askedAt.IsZero() || now.Sub(cv.askedAt) >= castVideoKeyReask {
		cv.askedAt = now
		cv.send(map[string]any{"t": "vkey"})
	}
}

func (cv *castVideo) drop() {
	if cv.dec != nil {
		cv.dec.Close()
		cv.dec = nil
	}
}

// close lets the decoder go; one busy with a chunk is let go when it is done with it, and nobody waits.
func (cv *castVideo) close() {
	cv.stop.Do(func() {
		if cv.done != nil {
			close(cv.done)
		}
	})
	end := func() {
		defer cv.mu.Unlock()
		cv.closed = true
		cv.drop()
	}
	if cv.mu.TryLock() {
		end()
		return
	}
	go func() {
		cv.mu.Lock()
		end()
	}()
}

// newVideo is a receiver for this view's line, with the decoder maker the view opened with.
func (v *castView) newVideo() *castVideo {
	decoder := v.decoder
	if decoder == nil {
		decoder = newCastDecoder // a view openCastAt did not make
	}
	return newCastVideo(decoder, func(msg map[string]any) {
		if out := v.out.Load(); out != nil && out.line != nil {
			out.line.Send(msg)
		}
	})
}

// videoMessage takes the line's H.264 words off the line's goroutine: `video`
// starts or ends the receiver, a `vframe` becomes a frame with its decoded
// picture (cast.go · retake draws it); nil when there is nothing for the view.
func (v *castView) videoMessage(m map[string]any) map[string]any {
	switch m["t"] {
	case "video":
		if codec, _ := m["codec"].(string); codec != "" {
			out := v.out.Load()
			if v.video.Load() == nil && out != nil && castVideoWanted(out.line) {
				v.video.Store(v.newVideo())
			}
		} else if cv := v.video.Swap(nil); cv != nil {
			v.meter.emptied()
			cv.close()
		}
		if _, told := num(m, "scaleMax"); told {
			return m // how sharp the view may ask to be now (cast.go · take)
		}
		return nil
	case "vframe":
		cv := v.video.Load()
		if cv == nil {
			return nil
		}
		pic := cv.push(m)
		if pic == nil {
			return nil
		}
		frame := map[string]any{"t": "frame", "seq": m["seq"], "w": m["w"], "h": m["h"], "$picture": pic}
		if meta, ok := m["meta"].(map[string]any); ok {
			frame["meta"] = meta
		}
		return frame
	}
	return m
}
