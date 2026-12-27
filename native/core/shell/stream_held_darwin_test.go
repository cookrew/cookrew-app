//go:build darwin && !ios && cgo

package shell

import (
	"bytes"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"math"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/h264dec"
)

// bgrx is a picture's rows as a stream's buffer has them.
func bgrx(img *image.RGBA) []byte {
	out := make([]byte, len(img.Pix))
	for i := 0; i < len(out); i += 4 {
		out[i], out[i+1], out[i+2], out[i+3] = img.Pix[i+2], img.Pix[i+1], img.Pix[i], 255
	}
	return out
}

func heldOf(t testing.TB, img *image.RGBA) heldPicture {
	t.Helper()
	p, err := newHeldPicture(bgrx(img), img.Stride, img.Rect.Dx(), img.Rect.Dy())
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func rgbaOf(src image.Image) *image.RGBA {
	out := image.NewRGBA(image.Rect(0, 0, src.Bounds().Dx(), src.Bounds().Dy()))
	draw.Draw(out, out.Rect, src, src.Bounds().Min, draw.Src)
	return out
}

// textDesk is a desktop of words at 1280 wide, light and dark windows.
func textDesk(t testing.TB) *image.RGBA {
	t.Helper()
	small, _, _, err := fitJPEG(retinaDesk(t), Fit{MaxSide: 1280, Quality: 95})
	if err != nil {
		t.Fatal(err)
	}
	src, err := jpeg.Decode(bytes.NewReader(small))
	if err != nil {
		t.Fatal(err)
	}
	return rgbaOf(src.(interface {
		SubImage(image.Rectangle) image.Image
	}).SubImage(image.Rect(0, 0, 1280, even(src.Bounds().Dy()))))
}

// colours is a picture with every hue in it, in soft shapes, as a photograph has.
func colours(w, h int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			fx, fy := float64(x)/float64(w), float64(y)/float64(h)
			img.SetRGBA(x, y, color.RGBA{
				uint8(127 + 120*math.Sin(9*fx+2*fy)), uint8(127 + 120*math.Sin(5*fy-3*fx+1)), uint8(127 + 120*math.Sin(7*(fx+fy)+4)), 255,
			})
		}
	}
	return img
}

// heldStream is a stream whose picture is the test's: what it hands over can be another than its JPEG.
type heldStream struct {
	mu    sync.Mutex
	seq   uint64
	jpeg  []byte
	held  *image.RGBA
	fail  error
	out   int // handed over and not let go
	stops int
}

func (s *heldStream) Frame(req StreamRequest) (StreamFrame, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail != nil {
		return StreamFrame{}, s.fail
	}
	return StreamFrame{Same: req.Since == s.seq, Named: req.Named, JPEG: s.jpeg, Seq: s.seq, Width: s.held.Rect.Dx(), Height: s.held.Rect.Dy()}, nil
}
func (s *heldStream) Stop() { s.mu.Lock(); s.stops++; s.mu.Unlock() }
func (s *heldStream) Hold() (heldPicture, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail != nil {
		return heldPicture{}, s.fail
	}
	p, err := newHeldPicture(bgrx(s.held), s.held.Stride, s.held.Rect.Dx(), s.held.Rect.Dy())
	if err != nil {
		return heldPicture{}, err
	}
	s.out++
	free := p.Release
	p.Seq, p.Release = s.seq, func() { s.mu.Lock(); s.out--; s.mu.Unlock(); free() }
	return p, nil
}
func (s *heldStream) JPEG(heldPicture, int) ([]byte, error) { return s.jpeg, nil }

func jpegQ(t testing.TB, img image.Image, q int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: q}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

var heldRect = map[string]any{"x": 0.0, "y": 0.0, "width": 1280.0, "height": 800.0}

// heldBridge is the app with one region streamed by s, already asked for once.
func heldBridge(t *testing.T, s screenStream) *Bridge {
	t.Helper()
	b, _, _ := bridge()
	b.openStream = func(StreamRequest) (screenStream, error) { return s, nil }
	if _, err := b.Ask("$shell:stream", []any{map[string]any{"op": "frame", "named": true, "rect": heldRect, "maxSide": 1280.0}}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(b.streams.stopAll)
	return b
}

// Before a card goes by name its picture is made both ways, and only one that comes out the same may.
func TestAPictureByNameIsProvenAgainstItsJPEG(t *testing.T) {
	desk, photo := textDesk(t), colours(1280, 800)
	swapped := image.NewRGBA(photo.Rect)
	for i := 0; i < len(photo.Pix); i += 4 {
		swapped.Pix[i], swapped.Pix[i+1], swapped.Pix[i+2], swapped.Pix[i+3] = photo.Pix[i+2], photo.Pix[i+1], photo.Pix[i], 255
	}
	moved := func(img *image.RGBA, by int) *image.RGBA {
		out := image.NewRGBA(img.Rect)
		draw.Draw(out, out.Rect, img, image.Pt(0, by), draw.Src)
		return out
	}
	for _, c := range []struct {
		what       string
		as, byName *image.RGBA
		ok         bool
	}{
		{"words", desk, desk, true},
		{"a photograph", photo, photo, true},
		{"black", desk, image.NewRGBA(desk.Rect), false},
		{"red and blue in each other's place", photo, swapped, false},
		{"words a row out of place", desk, moved(desk, 1), false},
		{"a photograph a tenth out of place", photo, moved(photo, 80), false},
	} {
		s := &heldStream{seq: 1, jpeg: jpegQ(t, c.as, 90), held: c.byName}
		b := heldBridge(t, s)
		out, err := b.Ask("$shell:stream", []any{map[string]any{"op": "prove", "rect": heldRect, "maxSide": 1280.0}})
		if err != nil {
			t.Fatalf("%s: %v", c.what, err)
		}
		m := out.(map[string]any)
		t.Logf("%-36s %.1f dB", c.what, m["db"])
		if m["ok"] != c.ok {
			t.Errorf("%s: passes %v at %v dB", c.what, m["ok"], m["db"])
		}
		if s.out != 0 {
			t.Errorf("%s: %d pictures not let go", c.what, s.out)
		}
	}
}

// One encoder takes a card's pictures both ways, one after another: by name, at the stream's size and
// at a smaller one, the picture is today's.
func TestAPictureByNameIsTodaysPicture(t *testing.T) {
	desk := textDesk(t)
	src := jpegQ(t, desk, 90)
	w, h := desk.Rect.Dx(), desk.Rect.Dy()
	decoded := func(t *testing.T, how func(s h264Session) ([]byte, bool, error)) *image.RGBA {
		t.Helper()
		enc, err := newH264("main", 20_000_000, 30)
		if err != nil {
			t.Fatal(err)
		}
		defer enc.Close()
		dec, err := h264dec.New()
		if err != nil {
			t.Fatal(err)
		}
		defer dec.Close()
		unit, key, err := how(enc)
		if err != nil || !key {
			t.Fatalf("key %v, %v", key, err)
		}
		img, err := dec.Decode(unit)
		if err != nil || img == nil {
			t.Fatalf("read back: %v", err)
		}
		return img
	}
	p := heldOf(t, desk)
	defer p.Release()
	for _, size := range [][2]int{{w, h}, {w / 2, even(h / 2)}} {
		today := decoded(t, func(s h264Session) ([]byte, bool, error) {
			var region *H264Region
			if size[0] != w {
				region = &H264Region{Source: [4]float64{0, 0, float64(w), float64(h)}, Dest: [4]float64{0, 0, float64(size[0]), float64(size[1])}}
			}
			return s.Encode(src, true, 0, size[0], size[1], region)
		})
		named := decoded(t, func(s h264Session) ([]byte, bool, error) { return s.EncodeHeld(p, true, 0, size[0], size[1]) })
		db := alikeDB(today, named)
		t.Logf("%dx%d: %.1f dB between the two ways", size[0], size[1], db)
		if least := map[bool]float64{true: 34, false: 24}[size[0] == w]; db < least {
			t.Errorf("%dx%d: %.1f dB apart from today's", size[0], size[1], db)
		}
	}

	// Both ways in one session, and the same picture again after newer ones.
	enc, err := newH264("main", 20_000_000, 30)
	if err != nil {
		t.Fatal(err)
	}
	defer enc.Close()
	dec, err := h264dec.New()
	if err != nil {
		t.Fatal(err)
	}
	defer dec.Close()
	var last *image.RGBA
	step := func(i int, unit []byte, err error) {
		t.Helper()
		if err != nil {
			t.Fatalf("%d: %v", i, err)
		}
		if len(unit) == 0 {
			return
		}
		if last, err = dec.Decode(unit); err != nil {
			t.Fatalf("%d: %v", i, err)
		}
	}
	unit, _, err := enc.Encode(src, true, 0, w, h, nil)
	step(0, unit, err)
	for i := 1; i <= 10; i++ {
		newer := heldOf(t, colours(w, h))
		unit, _, err := enc.EncodeHeld(newer, false, int64(i)*33_000, w, h)
		newer.Release()
		step(i, unit, err)
	}
	unit, _, err = enc.EncodeHeld(p, false, 400_000, w, h)
	step(11, unit, err)
	unit, _, err = enc.EncodeHeld(p, false, 440_000, w, h)
	step(12, unit, err)
	if db := alikeDB(desk, last); db < 28 {
		t.Errorf("after ten newer ones the first is %.1f dB from itself", db)
	}
}

// The newest picture is encoded, whichever was named, and its seq answered; a stream that ended, a
// locked screen, a region nobody streams give no picture and a reason, and the encoder goes on.
func TestAnEncodeByName(t *testing.T) {
	s := &heldStream{seq: 4, held: colours(640, 400), jpeg: []byte{0xff, 0xd8}}
	b := heldBridge(t, s)
	if _, err := b.Ask("$shell:h264", []any{map[string]any{"op": "open", "id": "a", "codec": "avc1.4d0033", "bitrate": 4e6, "framerate": 30.0}}); err != nil {
		t.Fatal(err)
	}
	encode := func(maxSide float64) map[string]any {
		t.Helper()
		out, err := b.Ask("$shell:h264", []any{map[string]any{"op": "encode", "id": "a", "stream": map[string]any{"rect": heldRect, "maxSide": maxSide}, "key": false, "timestamp": 0.0, "width": 640.0, "height": 400.0}})
		if err != nil {
			t.Fatal(err)
		}
		return out.(map[string]any)
	}
	if out := encode(1280); out["key"] != true || out["seq"] != uint64(4) || len(out["data"].([]byte)) == 0 {
		t.Fatalf("the first: %v %v", out["key"], out["seq"])
	}
	s.mu.Lock()
	s.seq = 9
	s.mu.Unlock()
	if out := encode(1280); out["key"] == true || out["seq"] != uint64(9) {
		t.Fatalf("a newer one: key %v seq %v", out["key"], out["seq"])
	}
	if out := encode(1920); out["data"] != nil || out["gone"] != "the region is not streamed" {
		t.Fatalf("another size than the one streamed: %v", out)
	}
	s.mu.Lock()
	s.fail = unavailable("the screen is locked")
	s.mu.Unlock()
	if out := encode(1280); out["data"] != nil || out["gone"] != "the screen is locked" || s.stops != 1 {
		t.Fatalf("locked: %v, stopped %d times", out, s.stops)
	}
	if out := encode(1280); out["gone"] != "the region is not streamed" {
		t.Fatalf("after it: %v", out)
	}
	if s.out != 0 {
		t.Fatalf("%d pictures not let go", s.out)
	}
	s.mu.Lock()
	s.fail = nil
	s.mu.Unlock()
	b.Ask("$shell:stream", []any{map[string]any{"op": "frame", "named": true, "rect": heldRect, "maxSide": 1280.0}})
	if out := encode(1280); len(out["data"].([]byte)) == 0 {
		t.Fatal("streamed again, it gives no picture")
	}
	if out, _ := b.Ask("$shell:stream", []any{map[string]any{"op": "frame", "named": true, "rect": heldRect, "maxSide": 1280.0}}); out.(map[string]any)["stream"] != uint64(2) {
		t.Fatalf("another stream says it is %v", out.(map[string]any)["stream"])
	}
}

// Asked by name, a stream that can answers its name, size and seq, "same" when nothing is newer; one
// that cannot answers its JPEG, and takes no part in the rest.
func TestAFrameByName(t *testing.T) {
	s := &heldStream{seq: 3, held: colours(640, 400), jpeg: []byte{0xff, 0xd8}}
	b := heldBridge(t, s)
	ask := func(b *Bridge, since float64) map[string]any {
		t.Helper()
		out, err := b.Ask("$shell:stream", []any{map[string]any{"op": "frame", "named": true, "rect": heldRect, "maxSide": 1280.0, "since": since}})
		if err != nil {
			t.Fatal(err)
		}
		return out.(map[string]any)
	}
	if out := ask(b, 0); out["named"] != true || out["seq"] != uint64(3) || out["width"] != 640 || out["jpeg"] != nil {
		t.Fatalf("by name: %v", out)
	}
	if out := ask(b, 3); out["same"] != true {
		t.Fatalf("the same: %v", out)
	}
	plain, _, _ := bridge()
	plain.openStream = func(StreamRequest) (screenStream, error) { return &fakeStream{seq: 1}, nil }
	t.Cleanup(plain.streams.stopAll)
	if out := ask(plain, 0); out["named"] == true || out["jpeg"] == nil {
		t.Fatalf("a stream that keeps its pictures: %v", out)
	}
	if _, err := plain.Ask("$shell:stream", []any{map[string]any{"op": "prove", "rect": heldRect, "maxSide": 1280.0}}); !isUnavailable(err) {
		t.Fatalf("proven all the same: %v", err)
	}
}

// A picture kept for a second look is looked at again after a while: black, or another's, it is no longer one.
func TestAKeptPictureIsStillItself(t *testing.T) {
	at := time.Unix(100, 0)
	grid := bytes.Repeat([]byte{200, 60, 90, 20, 20, 24}, 128)
	black := make([]byte, len(grid))
	looks := 0
	look := func(g []byte, ok bool) func() ([]byte, bool) { return func() ([]byte, bool) { looks++; return g, ok } }
	var h heldSight
	for _, step := range []struct {
		what  string
		seq   uint64
		after time.Duration
		grid  []byte
		read  bool
		still bool
		looks int
	}{
		{"new", 1, 0, grid, true, true, 1},
		{"at once again: not looked at", 1, 100 * time.Millisecond, black, true, true, 1},
		{"later, itself", 1, time.Second, grid, true, true, 2},
		{"later, black", 1, 2 * time.Second, black, true, false, 3},
		{"a newer one, black in truth", 2, 3 * time.Second, black, true, true, 4},
		{"and still so", 2, 4 * time.Second, black, true, true, 5},
		{"one that can no longer be read", 2, 5 * time.Second, nil, false, false, 6},
		{"one that never could", 3, 6 * time.Second, nil, false, true, 7},
		{"is taken as it is", 3, 9 * time.Second, black, true, true, 7},
	} {
		if got := h.still(step.seq, at.Add(step.after), look(step.grid, step.read)); got != step.still || looks != step.looks {
			t.Errorf("%s: %v after %d looks", step.what, got, looks)
		}
	}
	if !strings.Contains(unavailable(pictureTaken).Error(), StreamUnavailable) {
		t.Error("a picture taken back must send the daemon to its own capture")
	}
	// What the look sees of a buffer: its places, in B, G, R.
	img := image.NewRGBA(image.Rect(0, 0, 160, 160))
	draw.Draw(img, img.Rect, image.NewUniform(color.RGBA{10, 20, 30, 255}), image.Point{}, draw.Src)
	draw.Draw(img, image.Rect(150, 150, 160, 160), image.NewUniform(color.RGBA{200, 100, 50, 255}), image.Point{}, draw.Src)
	p := heldOf(t, img)
	defer p.Release()
	seen, ok := gridOf(p.Buffer)
	if !ok || !bytes.Equal(seen[:3], []byte{30, 20, 10}) || !bytes.Equal(seen[len(seen)-3:], []byte{50, 100, 200}) {
		t.Errorf("the look saw %v … %v (%v)", seen[:3], seen[len(seen)-3:], ok)
	}
}

// What a frame costs in the app both ways; today's crosses to the daemon and back besides.
func BenchmarkByNameAndAsToday(b *testing.B) {
	desk := textDesk(b)
	w, h := desk.Rect.Dx(), desk.Rect.Dy()
	p := heldOf(b, desk)
	defer p.Release()
	for name, way := range map[string]func(h264Session, int) error{
		"today": func(s h264Session, i int) error {
			made, err := jpegOfBuffer(p.Buffer, 90) // the JPEG is made anew for each frame
			if err == nil {
				_, _, err = s.Encode(made, i == 0, int64(i)*33_000, w, h, nil)
			}
			return err
		},
		"by name": func(s h264Session, i int) error {
			gridOf(p.Buffer)
			_, _, err := s.EncodeHeld(p, i == 0, int64(i)*33_000, w, h)
			return err
		},
	} {
		b.Run(name, func(b *testing.B) {
			enc, err := newH264("main", 4_000_000, 30)
			if err != nil {
				b.Fatal(err)
			}
			defer enc.Close()
			for i := range b.N {
				if err := way(enc, i); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
