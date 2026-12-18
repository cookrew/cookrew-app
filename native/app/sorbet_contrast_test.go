package app

import (
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The phone look (sorbet_tokens.go) fills with black where the other skins fill
// with gold, and letters it in OnGold, white. Lettered in Ink instead, a gold
// fill on a phone was black on black (owner 12-18: the room sheet's DONE and the
// header's account initials could not be read).

// inkSpread is how far apart the darkest and lightest pixels inside r are, 0..255.
func inkSpread(img image.Image, r image.Rectangle) int {
	lo, hi := 255, 0
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			cr, cg, cb, _ := img.At(x, y).RGBA()
			l := int((299*cr + 587*cg + 114*cb) / 1000 >> 8)
			lo, hi = min(lo, l), max(hi, l)
		}
	}
	return hi - lo
}

func phoneLook(t *testing.T) Ink {
	t.Helper()
	sorbetOn(t)
	k := mobileInk(InkOf("ink", false), 390)
	if k.sorbet == nil {
		t.Fatal("the phone look is off")
	}
	return k
}

func TestAGoldButtonIsReadableOnThePhone(t *testing.T) {
	sorbetOn(t)
	k := phoneLook(t)
	img := ui.Render(func(c *ui.Context) {
		ui.Box(c).Size(200, 36).Children(func() {
			p7SheetFootButton(c, k, "Done", true, false, func() {}).Width(200)
		})
	}, 200, 36, 1)
	// The middle of the button, where its letters are: more than a fill's own shading.
	if got := inkSpread(img, image.Rect(70, 10, 130, 26)); got < 120 {
		t.Fatalf("the button's label does not stand out from its fill (spread %d)", got)
	}
}

func TestTheAccountInitialsAreReadableOnThePhone(t *testing.T) {
	sorbetOn(t)
	k := phoneLook(t)
	var a accountAvatar
	img := ui.Render(func(c *ui.Context) {
		a.draw(c, k, source.AccountFace{Username: "anvztor"}, 44)
	}, 44, 44, 1)
	if got := inkSpread(img, image.Rect(10, 14, 34, 30)); got < 120 {
		t.Fatalf("the account's initials do not stand out from its disc (spread %d)", got)
	}
}

// Owner 12-18 (S24): ⋯'s "Sounds on" row, filled for on, was a black bar.
func TestAnOnMenuRowIsReadableOnThePhone(t *testing.T) {
	k := phoneLook(t)
	s := p3Store(t, StopWorkspaces)
	img := ui.Render(func(c *ui.Context) {
		ui.Column(c).Width(260).Children(func() {
			s.moreItem(c, k, "speaker", "Sounds on", true, true, func() {}, nil)
		})
	}, 260, 32, 1)
	if got := inkSpread(img, image.Rect(30, 8, 120, 24)); got < 120 {
		t.Fatalf("the on row's label does not stand out from its fill (spread %d)", got)
	}
}
