//go:build darwin && !ios && cgo

package shell

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// solid is a w x h JPEG of one colour with a white square at (sx, sy).
func solid(t testing.TB, w, h int, c color.RGBA, sx, sy int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			px := c
			if x >= sx && x < sx+16 && y >= sy && y < sy+16 {
				px = color.RGBA{255, 255, 255, 255}
			}
			img.SetRGBA(x, y, px)
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 92}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// nalTypes is the NAL unit types of an Annex B access unit, in order.
func nalTypes(t *testing.T, au []byte) []int {
	t.Helper()
	var out []int
	for i := 0; i+4 < len(au); i++ {
		if au[i] == 0 && au[i+1] == 0 && au[i+2] == 0 && au[i+3] == 1 {
			out = append(out, int(au[i+4]&0x1f))
			i += 3
		}
	}
	if len(out) == 0 || !bytes.HasPrefix(au, []byte{0, 0, 0, 1}) {
		t.Fatalf("not Annex B: % x", au[:min(16, len(au))])
	}
	return out
}

func has(list []int, v int) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func encodeAsk(t *testing.T, b *Bridge, id string, pic []byte, key bool, ts float64, w, h int, region map[string]any) map[string]any {
	t.Helper()
	m := map[string]any{"op": "encode", "id": id, "bytes": pic, "key": key, "timestamp": ts, "width": float64(w), "height": float64(h)}
	if region != nil {
		m["region"] = region
	}
	out, err := b.Ask("$shell:h264", []any{m})
	if err != nil {
		t.Fatalf("encode: %v", err)
	}
	return out.(map[string]any)
}

// The words the daemon's cast-encoder.ts speaks, on the Mac's own encoder: a
// first picture is a key frame with its SPS and PPS (the phone needs no
// separate description), the next a delta, a key asked for is a key, and a
// new size starts again from a key.
func TestH264AskOnVideoToolbox(t *testing.T) {
	b, _, _ := bridge()
	out, err := b.Ask("$shell:h264", []any{map[string]any{"op": "supported", "codec": "avc1.4d0033", "width": 1920.0, "height": 1200.0}})
	if err != nil || out.(map[string]any)["supported"] != true {
		t.Fatalf("supported = %v, %v", out, err)
	}
	if out, _ := b.Ask("$shell:h264", []any{map[string]any{"op": "supported", "codec": "vp8", "width": 64.0, "height": 64.0}}); out.(map[string]any)["supported"] != false {
		t.Fatalf("vp8 supported = %v", out)
	}
	if _, err := b.Ask("$shell:h264", []any{map[string]any{"op": "open", "id": "a", "codec": "avc1.4d0033", "bitrate": 2e6, "framerate": 30.0}}); err != nil {
		t.Fatal(err)
	}
	first := encodeAsk(t, b, "a", solid(t, 641, 361, color.RGBA{30, 90, 200, 255}, 10, 10), false, 0, 641, 361, nil)
	if first["key"] != true {
		t.Fatalf("first chunk is not a key frame")
	}
	types := nalTypes(t, first["data"].([]byte))
	if !has(types, 7) || !has(types, 8) || !has(types, 5) {
		t.Fatalf("key frame NALs = %v, want SPS(7) PPS(8) IDR(5)", types)
	}
	second := encodeAsk(t, b, "a", solid(t, 641, 361, color.RGBA{30, 90, 200, 255}, 40, 10), false, 33_000, 641, 361, nil)
	if second["key"] == true || has(nalTypes(t, second["data"].([]byte)), 7) {
		t.Fatalf("second chunk should be a delta, NALs %v", nalTypes(t, second["data"].([]byte)))
	}
	if len(second["data"].([]byte)) >= len(first["data"].([]byte)) {
		t.Errorf("a delta (%d B) should be smaller than the key (%d B)", len(second["data"].([]byte)), len(first["data"].([]byte)))
	}
	asked := encodeAsk(t, b, "a", solid(t, 641, 361, color.RGBA{30, 90, 200, 255}, 80, 10), true, 66_000, 641, 361, nil)
	if asked["key"] != true {
		t.Fatal("a key frame asked for is not one")
	}
	resized := encodeAsk(t, b, "a", solid(t, 400, 300, color.RGBA{30, 90, 200, 255}, 80, 10), false, 99_000, 400, 300, nil)
	if resized["key"] != true {
		t.Fatal("a new size does not start from a key frame")
	}
	if _, err := b.Ask("$shell:h264", []any{map[string]any{"op": "rate", "id": "a", "bitrate": 5e5, "framerate": 10.0}}); err != nil {
		t.Fatal(err)
	}
	encodeAsk(t, b, "a", solid(t, 400, 300, color.RGBA{30, 90, 200, 255}, 90, 10), false, 132_000, 400, 300, nil)
	if _, err := b.Ask("$shell:h264", []any{map[string]any{"op": "close", "id": "a"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Ask("$shell:h264", []any{map[string]any{"op": "encode", "id": "a", "bytes": []byte{1}, "width": 64.0, "height": 64.0}}); err == nil {
		t.Fatal("a closed encoder still encodes")
	}
	if b.h264Open() != 0 {
		t.Fatalf("%d encoders left open", b.h264Open())
	}
}

// A layout stream's ROI: one rect of the JPEG into one rect of the canvas,
// and with skipSame a picture whose pixels did not change sends nothing.
func TestH264RegionSkipsTheSamePicture(t *testing.T) {
	b, _, _ := bridge()
	if _, err := b.Ask("$shell:h264", []any{map[string]any{"op": "open", "id": "r", "codec": "avc1.42e01f", "bitrate": 1e6, "framerate": 30.0}}); err != nil {
		t.Fatal(err)
	}
	defer b.Ask("$shell:h264", []any{map[string]any{"op": "close", "id": "r"}})
	pic := solid(t, 800, 600, color.RGBA{200, 40, 40, 255}, 100, 100)
	region := map[string]any{"source": []any{50.0, 50.0, 200.0, 150.0}, "dest": []any{0.0, 0.0, 400.0, 300.0}, "skipSame": true}
	first := encodeAsk(t, b, "r", pic, false, 0, 400, 300, region)
	if first["key"] != true {
		t.Fatal("first region chunk is not a key")
	}
	if again := encodeAsk(t, b, "r", pic, false, 33_000, 400, 300, region); again["data"] != nil {
		t.Fatalf("the same picture sent %d bytes", len(again["data"].([]byte)))
	}
	moved := solid(t, 800, 600, color.RGBA{200, 40, 40, 255}, 120, 100)
	if changed := encodeAsk(t, b, "r", moved, false, 66_000, 400, 300, region); changed["data"] == nil {
		t.Fatal("a changed picture sent nothing")
	}
	if keyed := encodeAsk(t, b, "r", moved, true, 99_000, 400, 300, region); keyed["data"] == nil || keyed["key"] != true {
		t.Fatal("a key asked for is sent even when nothing changed")
	}
}

// The daemon caps itself at 4; the app holds at most h264MaxSessions whatever it is asked.
func TestH264SessionsAreCapped(t *testing.T) {
	b, _, _ := bridge()
	for i := 0; i < h264MaxSessions; i++ {
		if _, err := b.Ask("$shell:h264", []any{map[string]any{"op": "open", "id": string(rune('a' + i)), "codec": "avc1.4d0033"}}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := b.Ask("$shell:h264", []any{map[string]any{"op": "open", "id": "z", "codec": "avc1.4d0033"}}); err == nil {
		t.Fatal("one more encoder than the cap was opened")
	}
	// Opening an id that is open replaces it and is no new session.
	if _, err := b.Ask("$shell:h264", []any{map[string]any{"op": "open", "id": "a", "codec": "avc1.4d0033"}}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < h264MaxSessions; i++ {
		b.Ask("$shell:h264", []any{map[string]any{"op": "close", "id": string(rune('a' + i))}})
	}
	if b.h264Open() != 0 {
		t.Fatal("encoders left open")
	}
}

// What is encoded is what was drawn: the stream decodes (ffmpeg, where the
// machine has it) to the picture's colours, the white square where it was.
func TestH264DecodesToThePicture(t *testing.T) {
	ff, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("no ffmpeg to decode with")
	}
	b, _, _ := bridge()
	b.Ask("$shell:h264", []any{map[string]any{"op": "open", "id": "d", "codec": "avc1.4d0033", "bitrate": 4e6, "framerate": 30.0}})
	defer b.Ask("$shell:h264", []any{map[string]any{"op": "close", "id": "d"}})
	var stream []byte
	for i := 0; i < 3; i++ {
		out := encodeAsk(t, b, "d", solid(t, 320, 240, color.RGBA{30, 90, 200, 255}, 100+i*20, 100), false, float64(i*33_000), 320, 240, nil)
		stream = append(stream, out["data"].([]byte)...)
	}
	dir := t.TempDir()
	in, raw := filepath.Join(dir, "s.h264"), filepath.Join(dir, "f.rgb")
	os.WriteFile(in, stream, 0o600)
	if msg, err := exec.Command(ff, "-v", "error", "-f", "h264", "-i", in, "-f", "rawvideo", "-pix_fmt", "rgb24", raw).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg: %v %s", err, msg)
	}
	px, _ := os.ReadFile(raw)
	const fw, fh = 320, 240
	if len(px) != 3*fw*fh*3 {
		t.Fatalf("decoded %d bytes, want 3 frames of %dx%d", len(px), fw, fh)
	}
	last := px[2*fw*fh*3:]
	at := func(x, y int) [3]int {
		i := (y*fw + x) * 3
		return [3]int{int(last[i]), int(last[i+1]), int(last[i+2])}
	}
	near := func(got [3]int, want [3]int) bool {
		for i := range got {
			if d := got[i] - want[i]; d > 14 || d < -14 {
				return false
			}
		}
		return true
	}
	if bg := at(20, 20); !near(bg, [3]int{30, 90, 200}) {
		t.Errorf("background decodes to %v, want ~(30,90,200)", bg)
	}
	if sq := at(148, 108); !near(sq, [3]int{255, 255, 255}) {
		t.Errorf("the square (moved to x=140) decodes to %v, want white", sq)
	}
}

// What a frame of a Retina desktop costs on this Mac's encoder, fitted to
// the cast's 1920 (COOKREW_BENCH_FRAME: a real screenshot).
func BenchmarkH264RetinaDesk(b *testing.B) {
	pic := retinaDesk(b)
	fitted, w, h, err := fitJPEG(pic, Fit{MaxSide: 1920, Quality: 70})
	if err != nil {
		b.Fatal(err)
	}
	s, err := newH264("main", 6_000_000, 30)
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	b.ResetTimer()
	var bytesOut int
	start := time.Now()
	for i := 0; i < b.N; i++ {
		data, _, err := s.Encode(fitted, i == 0, int64(i)*33_000, even(w), even(h), nil)
		if err != nil {
			b.Fatal(err)
		}
		bytesOut += len(data)
	}
	b.ReportMetric(float64(bytesOut)/float64(b.N), "B/frame")
	b.ReportMetric(float64(time.Since(start).Milliseconds())/float64(b.N), "ms/frame")
	if s.Hardware() {
		b.ReportMetric(1, "hardware")
	}
}
