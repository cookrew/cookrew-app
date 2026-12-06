package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE SIGNED-OUT INVITE IN A SKIN'S FACE (Test Line #1, 0.7.15 point 5): the
// sentence over SIGN IN was a box one line tall and 266 wide, Chrome's serif
// width. In Glass's mono it wrapped, and the button covered its second line.
// The sentence is measured in the worn face; no gold (the button) may fall
// inside it, in any skin, with or without the line under the button.
func TestP5InviteSignInSentenceClearsTheButton(t *testing.T) {
	for _, skin := range []string{"glass", "poi", "ink"} {
		for _, line := range []string{"", "That sign-in did not finish. Try it again from here."} {
			k := InkOf(skinFrom(skin), skinNight(skinFrom(skin), true, false))
			draw := func(ctx *ui.Context) {
				p5InviteView(ctx, k, p5InviteState{kind: "signed-out"}, false, false, line, 1.79e12,
					func() {}, func() {}, func() {}, func() {}, func() {})
			}
			tt := ui.NewTester(draw, 1180, 760)
			tt.Frame()
			why, ok := tt.Find(p5SignInWhy)
			if !ok {
				t.Fatalf("%s: no %q", skin, p5SignInWhy)
			}
			img := tt.Image()
			gold := k.Gold
			for y := int(why.Y); y < int(why.Y+why.H); y++ {
				for x := int(why.X); x < int(why.X+why.W); x++ {
					c := img.RGBAAt(x, y)
					if glassNear(c.R, gold.R, 10) && glassNear(c.G, gold.G, 10) && glassNear(c.B, gold.B, 10) {
						t.Fatalf("%s (line %q): the Sign in button covers the sentence at %d,%d (sentence %v)", skin, line, x, y, why)
					}
				}
			}
			if line != "" {
				under, ok := tt.Find(line)
				if !ok {
					t.Fatalf("%s: no line under the button", skin)
				}
				if under.Y < why.Y+why.H {
					t.Errorf("%s: the line under the button (%v) climbs over the sentence (%v)", skin, under, why)
				}
			}
		}
	}
}
