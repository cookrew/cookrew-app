package app

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"io"
	"net/http"
	"runtime"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// photoMachine is a machine whose file artifact, and whose shared file, is body.
type photoMachine struct {
	remoteLike
	mime string
	body []byte
}

func (p photoMachine) answer() (*api.Answer, error) {
	return &api.Answer{Status: 200, Header: http.Header{"Content-Type": {p.mime}}, Body: p.body}, nil
}

func (p photoMachine) ArtifactView(context.Context, string) (*api.Answer, error) { return p.answer() }
func (p photoMachine) FilesRaw(context.Context, string, string) (*api.Answer, error) {
	return p.answer()
}

// photoRoads are the two ways a machine's picture comes to the sheet: a file card's artifact,
// and a file of the shared folders.
var photoRoads = []struct {
	name string
	open func(*Store)
}{
	{"artifact", func(s *Store) { s.openArtifact("photo", "photo.jpg") }},
	{"files", func(s *Store) {
		s.filesGo(&filesLocation{Kind: "file", Root: &fileRoot{Path: "/x"}, Name: "photo.jpg"})
	}},
}

// servesPhoto puts body behind sw's machine; false on this Mac's own agents, which have no such
// road: their files are on this disk, and the system opens them.
func servesPhoto(sw *sourceWorld, mime string, body []byte) bool {
	far, ok := sw.s.src.(remoteLike)
	if ok {
		sw.s.src = photoMachine{far, mime, body}
	}
	return ok
}

// sheetReady runs sw until the sheet up has what it fetched (a loaded machine is slow to decode).
func sheetReady(t *testing.T, sw *sourceWorld) {
	t.Helper()
	for i := 0; i < 50; i++ {
		sw.settle()
		a := sw.s.teams.artifact
		if f := sw.s.teams.files; f != nil {
			a = f.preview
		}
		if a != nil && a.phase != "loading" {
			return
		}
	}
	t.Fatalf("the sheet still loads: %q", sw.tt.Texts())
}

// middleOf is the middle of the pixels where only channel ch (0 red, 1 green, 2 blue) is full.
func middleOf(img *image.RGBA, ch int) (image.Point, int) {
	var sum image.Point
	n := 0
	for y := img.Rect.Min.Y; y < img.Rect.Max.Y; y++ {
		for x := img.Rect.Min.X; x < img.Rect.Max.X; x++ {
			p := img.Pix[img.PixOffset(x, y):]
			if p[ch] > 245 && p[(ch+1)%3] < 12 && p[(ch+2)%3] < 12 {
				sum, n = sum.Add(image.Pt(x, y)), n+1
			}
		}
	}
	if n == 0 {
		return sum, 0
	}
	return sum.Div(n), n
}

// A photo held upright is stored on its side with its turn in the EXIF: the sheet shows it
// upright on every way in that has the sheet.
func TestArtifactSheetShowsAPhotoUpright(t *testing.T) {
	photo := sidewaysPhoto(t) // 64×48 as stored: red over blue at the left, green at the right
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		if !servesPhoto(sw, "image/jpeg", photo) {
			if sw.s.openArtifact("photo", "photo.jpg"); sw.s.teams.artifact != nil {
				t.Fatal("this Mac's own agents have the sheet now: serve them the photo too")
			}
			return
		}
		for _, road := range photoRoads {
			sw.s.teams.artifact, sw.s.teams.files = nil, nil
			road.open(sw.s)
			sheetReady(t, sw)
			img := sw.tt.Image()
			red, r := middleOf(img, 0)
			green, g := middleOf(img, 1)
			blue, b := middleOf(img, 2)
			if r < 1000 || g < 1000 || b < 1000 {
				t.Fatalf("%s: the photo is not drawn (red %d, green %d, blue %d pixels): %q", road.name, r, g, b, sw.tt.Texts())
			}
			if blue.X >= red.X || green.Y <= red.Y || green.Y <= blue.Y || red.Y-blue.Y > 4 || blue.Y-red.Y > 4 {
				t.Fatalf("%s: red %v, blue %v, green %v; want blue and red side by side over green", road.name, red, blue, green)
			}
		}
	})
}

// goroutineName is the running goroutine's, "goroutine 12".
func goroutineName() string {
	b := make([]byte, 64)
	b = b[:runtime.Stack(b, false)]
	return string(b[:bytes.IndexByte(b, '[')])
}

// A picture is decoded beside the window's thread: a 12-megapixel photo takes half a second,
// and the window stood still for it. The picture here is of a format of the test's own, whose
// decoder says where it ran.
func TestArtifactSheetDecodesOffTheWindowsThread(t *testing.T) {
	const magic = "cookrew-thread-test"
	ran := make(chan string, 8)
	image.RegisterFormat("cookrew-thread-test", magic, func(io.Reader) (image.Image, error) {
		ran <- goroutineName()
		return image.NewRGBA(image.Rect(0, 0, 4, 4)), nil
	}, func(io.Reader) (image.Config, error) {
		return image.Config{ColorModel: color.RGBAModel, Width: 4, Height: 4}, nil
	})
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		if !servesPhoto(sw, "image/png", []byte(magic)) {
			return // no sheet there: TestArtifactSheetShowsAPhotoUpright says so
		}
		for _, road := range photoRoads {
			sw.s.teams.artifact, sw.s.teams.files = nil, nil
			road.open(sw.s)
			sheetReady(t, sw) // what the window's thread is given runs here, on this goroutine
			select {
			case on := <-ran:
				if on == goroutineName() {
					t.Fatalf("%s: decoded on the window's thread", road.name)
				}
			default:
				t.Fatalf("%s: the picture was not decoded", road.name)
			}
		}
	})
}
