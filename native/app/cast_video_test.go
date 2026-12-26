package app

import (
	"errors"
	"image"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/h264dec"
	"github.com/cookrew/cookrew-app/native/core/source"
)

type fakeDec struct {
	fail   bool
	closed bool
	seen   int
}

func (d *fakeDec) Decode(au []byte) (*image.RGBA, error) {
	d.seen++
	if d.fail {
		return nil, errors.New("bad")
	}
	return image.NewRGBA(image.Rect(0, 0, 4, 2)), nil
}
func (d *fakeDec) Close() { d.closed = true }

type sentLog struct{ msgs []map[string]any }

func (l *sentLog) send(m map[string]any) { l.msgs = append(l.msgs, m) }
func (l *sentLog) kinds() []string {
	var out []string
	for _, m := range l.msgs {
		out = append(out, m["t"].(string))
	}
	return out
}

func chunk(n int, key bool) map[string]any {
	return map[string]any{"t": "vframe", "seq": float64(n), "n": float64(n), "key": key, "w": 4.0, "h": 2.0, "h264": []byte{0, 0, 0, 1, 0x65}}
}

// cast-video-decoder.ts's rules: every chunk acknowledged, a delta with no key
// before it or after a gap asks for a key (again only after the re-ask time),
// and a decoder that keeps failing gives up and says JPEG.
func TestCastVideoFollowsTheConsolesDecoder(t *testing.T) {
	var log sentLog
	clock := time.Unix(100, 0)
	dec := &fakeDec{}
	cv := &castVideo{newDecoder: func() (h264dec.Decoder, error) { return dec, nil }, send: log.send, now: func() time.Time { return clock }, broken: true}

	if cv.push(chunk(1, false)) != nil {
		t.Fatal("a delta with no key before it was decoded")
	}
	if got := log.kinds(); len(got) != 2 || got[0] != "vack" || got[1] != "vkey" {
		t.Fatalf("sent %v, want vack then vkey", got)
	}
	if cv.push(chunk(2, true)) == nil {
		t.Fatal("a key frame made no picture")
	}
	if cv.push(chunk(3, false)) == nil {
		t.Fatal("the next delta made no picture")
	}
	log.msgs = nil
	// A gap: 5 after 3.
	if cv.push(chunk(5, false)) != nil {
		t.Fatal("a delta after a gap was decoded")
	}
	if got := log.kinds(); len(got) != 2 || got[1] != "vkey" {
		t.Fatalf("a gap sent %v", got)
	}
	log.msgs = nil
	cv.push(chunk(6, false))
	if got := log.kinds(); len(got) != 1 || got[0] != "vack" {
		t.Fatalf("a second break within the re-ask time sent %v (want only its vack)", got)
	}
	clock = clock.Add(castVideoKeyReask)
	log.msgs = nil
	cv.push(chunk(7, false))
	if got := log.kinds(); len(got) != 2 || got[1] != "vkey" {
		t.Fatalf("after the re-ask time: %v", got)
	}
	// Late and duplicate chunks are acknowledged, never decoded.
	seen := dec.seen
	log.msgs = nil
	cv.push(chunk(3, true))
	if dec.seen != seen || log.kinds()[0] != "vack" {
		t.Fatal("an old chunk was decoded")
	}

	// The decoder fails three times in a row: back to JPEG, said once.
	dec.fail = true
	log.msgs = nil
	for n := 8; n < 8+castVideoGiveUpAfter; n++ {
		clock = clock.Add(castVideoKeyReask)
		cv.push(chunk(n, true))
	}
	var codecs []map[string]any
	for _, m := range log.msgs {
		if m["t"] == "codecs" {
			codecs = append(codecs, m)
		}
	}
	if len(codecs) != 1 || codecs[0]["h264"] != false {
		t.Fatalf("giving up said %v", codecs)
	}
	if cv.push(chunk(20, true)) != nil || !dec.closed {
		t.Fatal("a view that gave up still decodes")
	}
}

type remoteLine struct{ sent []map[string]any }

func (l *remoteLine) Send(m map[string]any) { l.sent = append(l.sent, m) }
func (l *remoteLine) Close()                {}
func (l *remoteLine) Remote() bool          { return true }

type localLine struct{ remoteLine }

func (l *localLine) Remote() bool { return false }

// The view's side: `video` starts the receiver only on a line across the
// relay, a chunk becomes a frame carrying its picture at the chunk's size,
// and `video` with no codec ends it.
func TestCastViewTakesVideoOnARemoteLine(t *testing.T) {
	if !h264dec.Available() {
		t.Skip("no H.264 decoder on this system: the view keeps JPEG")
	}
	line := &remoteLine{}
	v := &castView{line: line}
	v.out.Store(&castOut{line})
	if v.videoMessage(map[string]any{"t": "video", "codec": "avc1.4d0033"}) != nil || v.video.Load() == nil {
		t.Fatal("video did not start the receiver")
	}
	dec := &fakeDec{}
	v.video.Load().newDecoder = func() (h264dec.Decoder, error) { return dec, nil }
	m := chunk(1, true)
	m["meta"] = map[string]any{"revision": 3.0}
	frame := v.videoMessage(m)
	if frame == nil || frame["t"] != "frame" || frame["w"] != 4.0 || frame["$picture"] == nil {
		t.Fatalf("frame = %v", frame)
	}
	if meta, _ := frame["meta"].(map[string]any); meta["revision"] != 3.0 {
		t.Fatalf("meta = %v", frame["meta"])
	}
	if line.sent[len(line.sent)-1]["t"] != "vack" {
		t.Fatalf("sent %v", line.sent)
	}
	if v.videoMessage(map[string]any{"t": "video", "codec": nil}) != nil || v.video.Load() != nil || !dec.closed {
		t.Fatal("video with no codec left the receiver running")
	}
	if v.videoMessage(chunk(2, true)) != nil {
		t.Fatal("a chunk with no receiver became a frame")
	}
	if got := v.videoMessage(map[string]any{"t": "ready"}); got["t"] != "ready" {
		t.Fatal("other messages are not the receiver's")
	}

	// A line to this Mac's own daemon never asks.
	local := &localLine{}
	lv := &castView{line: local}
	lv.out.Store(&castOut{local})
	lv.videoMessage(map[string]any{"t": "video", "codec": "avc1.4d0033"})
	if lv.video.Load() != nil || castVideoWanted(local) {
		t.Fatal("a local line took H.264")
	}
	var _ source.CastLine = line
}
