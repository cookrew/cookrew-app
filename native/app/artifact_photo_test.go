package app

import (
	"context"
	"image"
	"net/http"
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
			sw.settle()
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
