package shell

import (
	"bytes"
	"fmt"
	"image"
	"image/jpeg"
	"math"
	"time"
	"unsafe"

	"github.com/cookrew/cookrew-app/native/core/h264dec"
)

// A PICTURE HANDED TO THE ENCODER AS IT STANDS IN MEMORY.
//
// A watched screen's frame was made a JPEG, sent to the daemon, sent back, read and drawn again
// before it was encoded: some 50 of the 65 ms a frame took at 2560 wide (2026-12-27). Its stream and
// its encoder are both in this app. So the daemon asks for a frame by name (`named`), and gives the
// encoder the name: {op: "encode", stream: {rect, maxSide}, …}. The newest picture is encoded, which
// may be newer than the one named, and its seq is answered.
//
// Nobody may have looked at such a picture before a person does, so it is checked by itself, twice:
//   - prove: before a card goes by name, one picture both ways, as today and through the encoder and
//     back, and how alike they are;
//   - heldSight: a picture kept for a second look is still the one it was.

// heldPicture is a stream's picture kept for a while: its buffer (a CVPixelBuffer on a Mac).
type heldPicture struct {
	Buffer        unsafe.Pointer
	Seq           uint64
	Width, Height int
	Release       func()
}

// pictureHolder is a stream that can hand its newest picture over.
type pictureHolder interface {
	// Hold keeps the newest picture, behind the same check as a frame; its Release must be called.
	Hold() (heldPicture, error)
	// JPEG is a kept picture as a frame's JPEG is made.
	JPEG(p heldPicture, quality int) ([]byte, error)
}

// heldAlikeDB is how alike the two ways must be. A desktop of words comes out at 37 dB and a photograph
// at 45; words one row out of place at 18, and black, a colour in another's place, or a picture moved
// at less (stream_held_darwin_test.go). A grey screen has no colour to tell in another's place.
const heldAlikeDB = 30

// pictureTaken is why a kept picture is no longer one: the stream is ended, and the next ask starts afresh.
const pictureTaken = "a kept picture was taken back by the system"

// proveBitrate is no line's: the proof asks for the picture, not for few bytes.
const proveBitrate = 60_000_000

// prove encodes the region's picture by name, decodes it, and measures it against the JPEG of the same picture.
func (st *streams) prove(req StreamRequest) (float64, error) {
	p, holder, err := st.hold(req)
	if err != nil {
		return 0, err
	}
	defer p.Release()
	made, err := holder.JPEG(p, 90)
	if err != nil {
		return 0, err
	}
	want, err := jpeg.Decode(bytes.NewReader(made))
	if err != nil {
		return 0, err
	}
	enc, err := newH264("main", proveBitrate, StreamFPS)
	if err != nil {
		return 0, err
	}
	defer enc.Close()
	unit, _, err := enc.EncodeHeld(p, true, 0, even(p.Width), even(p.Height))
	if err != nil {
		return 0, err
	}
	dec, err := h264dec.New()
	if err != nil {
		return 0, err
	}
	defer dec.Close()
	got, err := dec.Decode(unit)
	if err != nil {
		return 0, err
	}
	if got == nil {
		return 0, fmt.Errorf("the encoder's picture could not be read back")
	}
	return alikeDB(want, got), nil
}

// alikeDB is how alike two pictures are over their colours (PSNR); 0 for two sizes, 99 for the same.
func alikeDB(a image.Image, b *image.RGBA) float64 {
	r := a.Bounds()
	if r.Dx() != b.Rect.Dx() || r.Dy() != b.Rect.Dy() || r.Empty() {
		return 0
	}
	sum, n := 0.0, 0
	for y := 0; y < r.Dy(); y += 2 {
		for x := 0; x < r.Dx(); x += 2 {
			ar, ag, ab, _ := a.At(r.Min.X+x, r.Min.Y+y).RGBA()
			at := b.PixOffset(b.Rect.Min.X+x, b.Rect.Min.Y+y)
			for i, v := range [3]uint32{ar, ag, ab} {
				d := float64(v>>8) - float64(b.Pix[at+i])
				sum += d * d
			}
			n += 3
		}
	}
	if sum == 0 {
		return 99
	}
	return math.Min(99, 10*math.Log10(255*255/(sum/float64(n))))
}

// heldSight remembers what a stream's newest picture looked like when it was first handed over.
type heldSight struct {
	seq     uint64
	at      time.Time // when it was last seen to be itself
	looked  []byte
	unclear bool // it could not be read: nothing to hold a later look against
}

const (
	heldLookAgain = 500 * time.Millisecond // a picture handed over again sooner is not looked at
	heldApart     = 24                     // levels of 255, the mean over the places looked at
)

// still says whether the picture of this seq is the one it was; look reads it.
func (h *heldSight) still(seq uint64, now time.Time, look func() ([]byte, bool)) bool {
	if seq == h.seq && (h.unclear || now.Sub(h.at) < heldLookAgain) {
		return true
	}
	seen, ok := look()
	if seq != h.seq {
		*h = heldSight{seq: seq, at: now, looked: seen, unclear: !ok}
		return true
	}
	if !ok {
		return false
	}
	apart := 0
	for i := range seen {
		apart += max(int(seen[i])-int(h.looked[i]), int(h.looked[i])-int(seen[i]))
	}
	h.at = now
	return apart <= heldApart*len(seen)
}
