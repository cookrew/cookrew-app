package app

import (
	"image"
	"os"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/h264dec"
	"github.com/egoist/mygo/ui"
)

func TestTheWatchTellsAStillPageFromNoPicture(t *testing.T) {
	at := time.Unix(1000, 0)
	after := func(d time.Duration) time.Time { return at.Add(d) }
	says := func(w *castWatch, d time.Duration, waiting, ask, rebuild, giveUp bool) {
		t.Helper()
		a, b, c, d2 := w.look(after(d), castPaceNow())
		if a != waiting || b != ask || c != rebuild || d2 != giveUp {
			t.Errorf("after %v: waiting %v ask %v rebuild %v give up %v, want %v %v %v %v", d, a, b, c, d2, waiting, ask, rebuild, giveUp)
		}
	}
	// A still page: a beat a second, and the machine's word that the picture stands.
	still := &castWatch{}
	for i := range 60 {
		still.beat()
		still.heard(false, after(time.Duration(i)*time.Second))
	}
	says(still, time.Minute, false, false, false, false)
	// Beats and not a word of a picture.
	silent := &castWatch{}
	for range castSilentBeats - 1 {
		silent.beat()
	}
	says(silent, 4*time.Second, false, false, false, false)
	silent.beat()
	says(silent, 5*time.Second, true, true, false, false)
	says(silent, 6*time.Second, true, false, false, false) // asked for once in a while
	says(silent, 10*time.Second, true, true, false, false)
	silent.heard(false, after(11*time.Second))
	says(silent, 11*time.Second, false, false, false, false)
	// Chunks came and made no picture: a key frame, another decoder, and after three of those JPEG.
	owed := &castWatch{}
	owed.heard(true, at)
	says(owed, castOwedFor-1, false, false, false, false)
	says(owed, castOwedFor, true, true, false, false)
	for i := range castVideoGiveUpAfter + 1 {
		says(owed, time.Duration(i+1)*castRebuildFor, true, true, true, i == castVideoGiveUpAfter)
	}
	owed.made()
	says(owed, 5*castRebuildFor, false, false, false, false)
}

// A view takes the watch's waits and the decoder maker when it opens, and one that stands for
// another keeps that one's: their goroutines run on beside a test that sets the package's.
func TestAViewKeepsWhatItOpenedWith(t *testing.T) {
	every, made := castWatchEvery, newCastDecoder
	t.Cleanup(func() { castWatchEvery, newCastDecoder = every, made })
	castWatchEvery, newCastDecoder = 7*time.Millisecond, func() (h264dec.Decoder, error) { return muteDec{}, nil }
	first := &castView{pace: castPaceFor(nil), decoder: castDecoderFor(nil)}
	castWatchEvery, newCastDecoder = 9*time.Millisecond, func() (h264dec.Decoder, error) { return nil, nil }
	next := &castView{pace: castPaceFor(first), decoder: castDecoderFor(first)}
	if first.pace.every != 7*time.Millisecond || next.pace != first.pace {
		t.Errorf("the first view looks every %v, the one that stands for it every %v", first.pace.every, next.pace.every)
	}
	if d, _ := next.decoder(); d != (muteDec{}) {
		t.Error("the view that stands for another makes its decoders with the package's maker")
	}
	if d, _ := next.newVideo().newDecoder(); d != (muteDec{}) {
		t.Error("its receiver is made with the package's maker")
	}
	if fresh := castPaceFor(&castView{}); fresh.every != 9*time.Millisecond {
		t.Errorf("a view that stands for one that never streamed looks every %v", fresh.every)
	}
}

// Over its last picture a page watched from afar says that the line is dialled again, or that the
// machine is there and its picture is not, on every way in; a still page says nothing, nor does
// this Mac's own window. The words are those a screen's card has.
func TestAnOldPictureIsSaidToBeOne(t *testing.T) {
	prev := castWatchEvery
	castWatchEvery = 5 * time.Millisecond
	t.Cleanup(func() { castWatchEvery = prev })
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		s := sw.s
		mac := &sharpMac{Source: s.src, far: sw.kind != sourceOwn}
		s.src = mac
		const w, h = 368, 560
		var slot *castView
		v := s.openCastAt(&slot, "rr-browser", "", nil)
		t.Cleanup(func() { closeCastAt(&slot) })
		show := func(m map[string]any) { mac.h.OnMessage(m); sw.settle() }
		mac.h.OnOpen()
		show(map[string]any{"t": "ready", "w": float64(w), "h": float64(h), "revision": 1.0})
		show(map[string]any{"t": "frame", "seq": 1.0, "w": float64(w), "h": float64(h), "$picture": markPage(w, h, false), "revision": 1.0})
		v.native = nil
		tt := ui.NewTester(func(c *ui.Context) { slot.view(c, InkOf(s.Skin, false), "page", w, h) }, w, h)
		says := func(words string) bool { tt.Frame(); return slices.Contains(tt.Texts(), words) }
		asked := func() (n int) {
			mac.mu.Lock()
			defer mac.mu.Unlock()
			for _, m := range mac.sent {
				if m["t"] == "vkey" {
					n++
				}
			}
			return
		}
		beats := func(n int) {
			for range n {
				mac.h.OnBeat()
			}
			time.Sleep(60 * time.Millisecond)
			sw.settle()
		}
		if !mac.far {
			beats(2 * castSilentBeats)
			if says("Waiting for a frame") || asked() != 0 {
				t.Fatal("this Mac's own window is watched for its beats")
			}
			return
		}
		for range 3 * castSilentBeats {
			mac.h.OnBeat()
			mac.h.OnMessage(map[string]any{"t": "same", "seq": 1.0})
		}
		beats(1)
		if says("Waiting for a frame") || asked() != 0 {
			t.Fatal("a still page is said to have stopped")
		}
		beats(castSilentBeats)
		if !says("Waiting for a frame") || asked() != 1 {
			t.Fatalf("five beats without a word of a picture: %q, %d key frames asked for", tt.Texts(), asked())
		}
		show(map[string]any{"t": "frame", "seq": 2.0, "w": float64(w), "h": float64(h), "$picture": markPage(w, h, false), "revision": 1.0})
		if says("Waiting for a frame") {
			t.Fatal("a picture came and it is still waited for")
		}

		mac.h.OnResuming(true)
		sw.settle()
		if says("Reconnecting") {
			t.Fatal("said at once: a line back within a second is not worth a word")
		}
		tt.Advance(castAwayFor + 100*time.Millisecond)
		if !says("Reconnecting") {
			t.Fatalf("the line is dialled again and the view says %q", tt.Texts())
		}
		mac.h.OnResuming(false)
		sw.settle()
		if says("Reconnecting") {
			t.Fatal("the line is back and still said to be away")
		}

		// The line ended, and another view stands for it with its picture until its own first one.
		mac.h.OnClose()
		sw.settle()
		if !says("Reconnecting") {
			t.Fatal("a line that ended is not said")
		}
		next := s.openCastAt(&slot, "rr-browser", "", v)
		next.redialled, next.native = true, nil
		if !says("Reconnecting") {
			t.Fatal("the view that stands for it shows its old picture without a word")
		}
		mac.h.OnOpen()
		show(map[string]any{"t": "ready", "w": float64(w), "h": float64(h), "revision": 1.0})
		show(map[string]any{"t": "frame", "seq": 1.0, "w": float64(w), "h": float64(h), "$picture": markPage(w, h, false), "revision": 1.0})
		if says("Reconnecting") {
			t.Fatal("its own picture came and it still says so")
		}
	})
}

// muteDec takes chunks and makes nothing of them, without a word: a decoder gone wrong as a
// phone's can.
type muteDec struct{}

func (muteDec) Decode([]byte) (*image.RGBA, error) { return nil, nil }
func (muteDec) Close()                             {}

// Against the Mac's real session and sender: a decoder that goes mute is replaced, and the view
// draws again, with no hand on it.
func TestADecoderGoneMuteIsMadeAnew(t *testing.T) {
	if !h264dec.Available() {
		t.Skip("no H.264 decoder on this system: the view keeps JPEG")
	}
	every, owed, rebuild, made := castWatchEvery, castOwedFor, castRebuildFor, newCastDecoder
	castWatchEvery, castOwedFor, castRebuildFor = 20*time.Millisecond, 200*time.Millisecond, 600*time.Millisecond
	t.Cleanup(func() { castWatchEvery, castOwedFor, castRebuildFor, newCastDecoder = every, owed, rebuild, made })
	var decoders atomic.Int32
	mute := func() (h264dec.Decoder, error) {
		if decoders.Add(1) == 1 {
			return muteDec{}, nil
		}
		return slowDec{}, nil
	}
	base := castMac(t, map[string]any{"chunks": 80, "everyMs": 33})
	log, v := followCast(t, base, mute, func(v *castView) bool { return v.frame != nil })
	if decoders.Load() < 2 || v.frame == nil {
		t.Fatalf("%d decoders, a picture %v", decoders.Load(), v.frame != nil)
	}
	keys := 0
	for _, text := range log.Heard {
		if len(text) > 11 && text[:11] == `{"t":"vkey"` {
			keys++
		}
	}
	if keys == 0 {
		t.Error("no key frame was asked for")
	}
}

// The report says what happened: a frame is painted when the window draws it, one replaced before
// is not, and chunks that waited for the decoder are said to have.
func TestTheReportSaysWhatHappened(t *testing.T) {
	s, _ := nativeStore(t, "https://docs.example/start", nil)
	mac := &sharpMac{Source: s.src, far: true}
	s.src = mac
	v := s.openCast("c1", "", nil)
	t.Cleanup(s.closeCast)
	mac.h.OnOpen()
	mac.h.OnMessage(map[string]any{"t": "ready", "w": 64.0, "h": 48.0, "revision": 1.0})
	show := func(seq int) {
		mac.h.OnMessage(map[string]any{"t": "frame", "seq": float64(seq), "jpeg": jpegOf(t, 64, 48), "revision": 1.0})
	}
	tt := ui.NewTester(func(c *ui.Context) { v.view(c, InkOf(s.Skin, false), "page", 400, 320) }, 400, 320)
	show(1)
	show(2)
	show(3)
	if r := v.meter.report(nowMs(), "relay"); r["frames"] != 3 || r["painted"] != 0 {
		t.Fatalf("three came and none was drawn yet: %v", r)
	}
	tt.Frame()
	tt.Frame() // drawn again, counted once
	show(4)
	tt.Frame()
	if r := v.meter.report(nowMs(), "relay"); r["painted"] != 2 {
		t.Fatalf("the window drew two of them, the report says %v", r["painted"])
	}

	m := newCastMeter(0)
	for i := range 4 {
		m.frame(i+1, 100, true, 0)
		m.queued()
	}
	for _, waited := range []float64{0, 40, 80, 120} {
		m.dequeued(waited)
	}
	if r := m.report(5000, "link"); r["decodeBacklogFrames"] != 3 || r["decodeBacklogMs"] != 120.0 {
		t.Fatalf("three waited, up to 120 ms: %v", r)
	}
	m.frame(9, 100, true, 6000)
	m.queued()
	m.dequeued(0)
	if r := m.report(10_000, "link"); r["decodeBacklogFrames"] != 0 || r["decodeBacklogMs"] != 0.0 {
		t.Fatalf("each found the decoder free: %v", r)
	}
}

// The words for the eyes (COOKREW_MARK_SHOTS=<folder>).
func TestTheOldPicturesPictures(t *testing.T) {
	if os.Getenv("COOKREW_MARK_SHOTS") == "" {
		t.Skip("COOKREW_MARK_SHOTS=<folder> to draw them")
	}
	for _, dark := range []bool{false, true} {
		var via toldVia
		s, _ := nativeStore(t, "https://docs.example/start", nil)
		mac := toldMac{&sharpMac{Source: s.src, far: true}, &via, ""}
		s.src, s.Link, s.PathRelayed = mac, "live", true
		v := s.openCast("c1", "", nil)
		mac.h.OnOpen()
		mac.h.OnMessage(map[string]any{"t": "ready", "w": 368.0, "h": 320.0, "revision": 1.0})
		mac.h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "w": 368.0, "h": 320.0, "$picture": markPage(368, 320, dark), "revision": 1.0})
		tt := ui.NewTester(func(c *ui.Context) { v.view(c, InkOf(s.Skin, false), "page", 368, 320) }, 368, 320)
		look := map[bool]string{false: "light", true: "dark"}[dark]
		v.waiting = true
		tt.Frame()
		markShot(t, tt, "waiting-"+look)
		v.waiting, v.resuming = false, true
		tt.Frame()
		tt.Advance(2 * time.Second)
		markShot(t, tt, "reconnecting-"+look)
		s.closeCast()
	}
}
