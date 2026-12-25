package app

import (
	"image"
	"net/http"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/egoist/mygo/ui"
)

// A photo held upright is stored on its side with its turn in the EXIF: the sheet shows it
// upright, whether it came as a card's artifact or out of the shared folders.
func TestArtifactSheetShowsAPhotoUpright(t *testing.T) {
	photo := sidewaysPhoto(t) // 64×48 as stored: red over blue at the left, green at the right
	header := http.Header{"Content-Type": {"image/jpeg"}}
	roads := map[string]func(*api.Answer) artifactPayload{
		"artifact": func(r *api.Answer) artifactPayload { return decodeArtifact(r.Header, r.Body, "photo.jpg") },
		"files": func(r *api.Answer) artifactPayload {
			return filePayload(r.Header, r.Body, "x-cookrew-file", "photo.jpg")
		},
	}
	for name, decode := range roads {
		t.Run(name, func(t *testing.T) {
			a := &artifactSheet{title: "photo.jpg", phase: "loading"}
			a.settle(&api.Answer{Status: 200, Header: header, Body: photo}, nil, decode)
			if a.phase != "ready" || a.picture == nil {
				t.Fatalf("phase %q, picture %v", a.phase, a.picture)
			}
			img := ui.Render(func(c *ui.Context) { ui.Image(c, a.picture).Size(48, 64).Fit(ui.Contain) }, 48, 64, 1)
			for _, at := range []struct {
				where string
				p     image.Point
				want  int // the channel that is strong there: 0 red, 1 green, 2 blue
			}{{"top left", image.Pt(10, 14), 2}, {"top right", image.Pt(38, 14), 0}, {"bottom", image.Pt(24, 50), 1}} {
				r, g, b, _ := img.At(at.p.X, at.p.Y).RGBA()
				got := [3]uint32{r >> 8, g >> 8, b >> 8}
				for ch, v := range got {
					if (ch == at.want) != (v > 128) {
						t.Fatalf("%s is %v, want only channel %d strong", at.where, got, at.want)
					}
				}
			}
		})
	}
}
