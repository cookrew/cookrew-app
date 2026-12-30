package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"slices"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func shotJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for i := range img.Pix {
		img.Pix[i] = 200
	}
	img.Set(1, 1, color.RGBA{A: 255})
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// shotSource is a machine with a conversation whose one turn carries a picture of 1600 by 1000. An
// old one does not know `side` and sends it whole.
type shotSource struct {
	source.Source
	small, whole []byte
	old          bool
	gate         chan struct{} // the whole picture waits for it
	mu           sync.Mutex
	asked        []int
	fails        bool
}

func (d *shotSource) StreamOpenWithWindow(context.Context, string, string) (api.Tagged, error) {
	yes := true
	raw, err := json.Marshal(map[string]any{"index": []any{map[string]any{"identity": "u1", "ordinal": 1}},
		"tail": map[string]any{"held": "u1", "final": true, "total": 1},
		"window": map[string]any{"total": 1, "blocks": []any{TraceBlock{ID: "u1", Ordinal: 1, Prompt: "Look at this", Reply: "Seen.", Final: &yes,
			File: "s.jsonl", Images: []TraceImage{{UUID: "p1", I: 0}}}}}})
	return api.Tagged{Body: raw}, err
}

func (d *shotSource) FollowTail(ctx context.Context, _ string, _ bool, _ func(json.RawMessage)) {
	<-ctx.Done()
}

func (d *shotSource) ReadImage(ctx context.Context, ref source.ImageRef) (string, []byte, error) {
	d.mu.Lock()
	d.asked = append(d.asked, ref.Side)
	fails := d.fails
	d.mu.Unlock()
	if ref.Side > 0 && !d.old {
		return "image/jpeg", d.small, nil
	}
	if ref.Side == 0 {
		select {
		case <-d.gate:
		case <-ctx.Done():
		}
	}
	if fails {
		return "", nil, errors.New("no answer")
	}
	return "image/jpeg", d.whole, nil
}

func (d *shotSource) sides() []int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return slices.Clone(d.asked)
}

// shotBox is where the picture stands: its label is on it too, as a word of its own.
func shotBox(sw *sourceWorld) (box ui.Rect) {
	for _, n := range sw.tt.AccessAll() {
		if n.Name == "Image" && n.Bounds.W*n.Bounds.H > box.W*box.H {
			box = n.Bounds
		}
	}
	return box
}

func shotWorld(t *testing.T, sw *sourceWorld, old bool) (*shotSource, *picture) {
	t.Helper()
	d := &shotSource{Source: sw.s.src, small: shotJPEG(t, 336, 210), whole: shotJPEG(t, 1600, 1000), old: old, gate: make(chan struct{})}
	sw.s.src = d
	sw.s.openFull("rr-reviewer")
	sw.settle()
	sw.settle()
	p := sw.s.deep.pictures.get(imageRefKey(source.ImageRef{TerminalID: "rr-reviewer", File: "s.jsonl", UUID: "p1"}))
	sw.until(t, "the row's picture", func() bool { return p.state == picShown })
	return d, p
}

// A row's picture is read small; opened, it stands at once in the picture's own shape and says that
// it reads the picture itself, which takes its place.
func TestAPictureIsReadSmallAndWholeWhenOpened(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		d, p := shotWorld(t, sw, false)
		if got := d.sides(); !slices.Equal(got, []int{rowSide}) || p.w != 336 || p.whole {
			t.Fatalf("asked %v and holds %v by %v", got, p.w, p.h)
		}
		sw.press(t, "Image")
		wantTexts(t, sw.tt, true, "Reading the picture…")
		small := shotBox(sw)
		if small.W <= 112 || small.W/small.H < 1.55 || small.W/small.H > 1.65 {
			t.Fatalf("opened, it stands %v", small)
		}
		close(d.gate)
		sw.until(t, "the picture itself", func() bool { return !p.asking })
		wantTexts(t, sw.tt, false, "Reading the picture…")
		if whole := shotBox(sw); p.w != 1600 || !p.whole || whole != small {
			t.Fatalf("the picture itself is %v by %v, at %v where the small one was at %v", p.w, p.h, whole, small)
		}
		sw.press(t, "Image") // closed
		sw.press(t, "Image") // and opened again: it is held
		if got := d.sides(); !slices.Equal(got, []int{rowSide, 0}) {
			t.Fatalf("asked %v", got)
		}
	})
}

// An older machine sends the picture itself for a small one: it is not asked for twice.
func TestAnOlderMachinesPictureIsAskedForOnce(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		d, p := shotWorld(t, sw, true)
		sw.press(t, "Image")
		if got := d.sides(); !slices.Equal(got, []int{rowSide}) || p.w != 1600 {
			t.Fatalf("asked %v and holds %v by %v", got, p.w, p.h)
		}
		wantTexts(t, sw.tt, false, "Reading the picture…")
	})
}

// One that does not come leaves the small one standing, and is asked for at the next opening.
func TestAPictureThatDoesNotComeLeavesTheSmallOne(t *testing.T) {
	sw := newSourceWorld(t, sourcePhone, 420)
	d, p := shotWorld(t, sw, false)
	close(d.gate)
	d.mu.Lock()
	d.fails = true
	d.mu.Unlock()
	sw.press(t, "Image")
	sw.until(t, "the read that fails", func() bool { return !p.asking })
	if p.state != picShown || p.w != 336 || len(d.sides()) != 2 {
		t.Fatalf("after a failure: %+v, asked %v", p, d.sides())
	}
	d.mu.Lock()
	d.fails = false
	d.mu.Unlock()
	sw.press(t, "Image")
	sw.press(t, "Image")
	sw.until(t, "the picture itself", func() bool { return !p.asking })
	if p.w != 1600 || len(d.sides()) != 3 {
		t.Fatalf("opened again: %v by %v, asked %v", p.w, p.h, d.sides())
	}
}
