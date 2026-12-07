package app

import (
	"context"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// diskPictures is the prompt's fixture that reads a picture from disk, as the daemon does for a path.
type diskPictures struct {
	*promptSource
}

func (d *diskPictures) ReadImage(_ context.Context, ref source.ImageRef) (string, []byte, error) {
	b, err := os.ReadFile(ref.Path)
	return "image/png", b, err
}

// redShot writes a real PNG of solid red, w×h, and returns its path.
func redShot(t *testing.T, name string, w, h int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{220, 20, 30, 255})
		}
	}
	p := filepath.Join(t.TempDir(), name)
	f, err := os.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		t.Fatal(err)
	}
	return p
}

// redIn counts the strongly red pixels of the frame inside r (DIPs).
func redIn(tt *ui.Tester, r ui.Rect) int {
	img := tt.Image()
	sc := float32(img.Bounds().Dx()) / 1180
	n := 0
	for y := int(r.Y * sc); y < int((r.Y+r.H)*sc); y++ {
		for x := int(r.X * sc); x < int((r.X+r.W)*sc); x++ {
			c := img.RGBAAt(x, y)
			if c.R > 180 && c.G < 80 && c.B < 80 {
				n++
			}
		}
	}
	return n
}

// A PICTURE IN THE DRAFT IS DRAWN (PictureStrip.tsx in .cr-prompt-pics; owner 12-04: the MyGo box showed only
// the file's name where Electron showed the picture): a 56×42 thumb, cover-cropped, read through the pictures'
// cache, with its 18px × at the top right. The × takes it out of the draft; Backspace in a box with no words
// takes the last one out.
func TestPromptPicturesAreDrawn(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows paths in the prompt box: a dropped file is escaped as Terminal.app escapes (C:\\Users\\… doubled), a C:\\ picture is no picture token, and macOS TemporaryItems drags do not exist — as the Electron Windows build (shared/attach.ts); native/FEATURE-GAPS.md W-P1")
	}
	w := newPromptDropWorldOn(t, func(p *promptSource) source.Source { return &diskPictures{promptSource: p} })
	s, tt := w.s, w.tt
	if err := tt.Click("Reviewer, working"); err != nil {
		t.Fatal(err)
	}
	if err := tt.Click("Open Reviewer in full"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	shot := redShot(t, "red shot.png", 160, 120)
	other := redShot(t, "second.png", 40, 40)
	draft := s.draftOf("rr-reviewer")
	*draft = withAttached("look at this", []string{shot, other})
	tt.Frame()
	w.pump("the picture read", func() bool {
		tt.Frame()
		return s.deep.pictures.get(imageRefKey(source.ImageRef{Path: shot})).state == picShown
	})
	tt.Frame()
	r, ok := tt.Find("red shot.png")
	if !ok {
		t.Fatalf("no thumb for the picture: %q", tt.Texts())
	}
	if r.W < 50 || r.W > 60 || r.H < 38 || r.H > 46 {
		t.Errorf("the thumb is %.0f×%.0f, want 56×42", r.W, r.H)
	}
	// Most of the thumb is the picture's own red (the × covers a corner of it).
	inset := ui.Rect{X: r.X + 2, Y: r.Y + 2, W: r.W - 4, H: r.H - 4}
	sc := float32(tt.Image().Bounds().Dx()) / 1180
	area := int(inset.W*sc) * int(inset.H*sc)
	if red := redIn(tt, inset); red < area*6/10 {
		t.Fatalf("the thumb shows %d red pixels of %d: the picture is not drawn", red, area)
	}
	// The ×: 18 round at the top right, takes it out of the draft.
	x, ok := tt.Find("Remove red shot.png")
	if !ok || x.W < 16 || x.W > 20 {
		t.Fatalf("the ×: %+v %v", x, ok)
	}
	if x.X+x.W < r.X+r.W-4 || x.Y > r.Y+4 {
		t.Errorf("the × is not at the thumb's top right: × %+v, thumb %+v", x, r)
	}
	if err := tt.Click("Remove red shot.png"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if got := pictureTokens(*draft); len(got) != 1 || got[0] != shellQuotePath(other) {
		t.Fatalf("after ×: pictures %q", got)
	}
	// Backspace in a box with no words takes the last picture out, not the words' letters.
	*draft = withShownWords(*draft, "")
	s.pr.bufSet = false
	tt.Frame()
	if err := tt.Click("Prompt Reviewer"); err != nil {
		t.Fatal(err)
	}
	tt.Key(0, ui.KeyBackspace)
	tt.Frame()
	if got := pictureTokens(*draft); len(got) != 0 {
		t.Fatalf("after Backspace: pictures %q (draft %q)", got, *draft)
	}
	if _, ok := tt.Find("second.png"); ok {
		t.Error("the removed picture's thumb is still drawn")
	}
}
