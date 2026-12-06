package app

import (
	"fmt"
	"math/rand"
	"testing"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// The crew's light at rest (⋯ → Agent light, Terrain or Every agent) is
// large faces filled with gradients, 112 to 196 of them under a crew of 34
// agents on a Retina display. MyGo keeps the mask of every face in the
// coverage atlas that text's glyphs share; v0.10.0 kept them all as it made
// room, and the glyphs painted after the faces (an open card, the prompt)
// found none, frame after frame: they showed as gaps, their advances kept —
// "Theme QA" drawn as "eme Q", a card's Chinese gone, "Mygo" typed as
// "My o" (2026-12-06). The fix is MyGo's (egoist/mygo#2952: large paths draw
// on the CPU and leave the atlas to the text); go.mod pins a v0.10.0 with it
// backported. This test fails on a MyGo without it.

// crowdedCrew is a crew like the owner's: 34 agents in five columns, each
// tied to two or three others.
func crowdedCrew() (map[string]zoom.Pos, []zoom.Tie) {
	rng := rand.New(rand.NewSource(7))
	at := map[string]zoom.Pos{}
	var ids []string
	for i := range 34 {
		id := fmt.Sprintf("a%02d", i)
		at[id] = zoom.Pos{X: float64(i%5) * zoom.COL, Y: float64(i/5) * zoom.ROW}
		ids = append(ids, id)
	}
	seen := map[[2]string]bool{}
	var ties []zoom.Tie
	for i, a := range ids {
		for range 2 + i%2 {
			b := ids[rng.Intn(len(ids))]
			if b == a || seen[[2]string{a, b}] || seen[[2]string{b, a}] {
				continue
			}
			seen[[2]string{a, b}] = true
			ties = append(ties, zoom.Tie{A: a, B: b})
		}
	}
	return at, ties
}

// lightUnderText paints the crew's light in mode ("" for none) under lines
// of text of many sizes, as a card and the prompt paint over the crew.
func lightUnderText(mode string) func(c *ui.Context) {
	at, ties := crowdedCrew()
	var faces []zoom.FoldFace
	if mode != "" {
		faces = zoom.RestLight(mode, at, ties)
	}
	paper := ui.Hex("#F4EFE6")
	K := cam{S: 0.75, Ox: 380, Oy: 140}
	return func(c *ui.Context) {
		ui.Box(c).Absolute().Left(0).Top(0).Size(1728, 1084).Background(paper).Draw(func(p *ui.Painter, r ui.Rect) {
			paintFoldFaces(p, r, K, faces, paper, 1)
			y := float32(20)
			for size := float32(14); size <= 58; size += 4 {
				p.Text(20, y, "Theme QA · Mygo · abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789", size, ui.Hex("#000000"))
				y += size * 1.3
			}
		})
	}
}

// inkOf counts the dark pixels of a Tester's frame: the light is the paper
// toned a little, and adds none.
func inkOf(tt *ui.Tester) int {
	img := tt.Image()
	n := 0
	for i := 0; i < len(img.Pix); i += 4 {
		if img.Pix[i] < 100 && img.Pix[i+1] < 100 && img.Pix[i+2] < 100 {
			n++
		}
	}
	return n
}

func TestCrewLightLeavesTheTextItsGlyphs(t *testing.T) {
	alone := ui.NewTester(lightUnderText(""), 1728, 1084)
	alone.SetScale(2)
	alone.Frame()
	want := inkOf(alone)
	if want == 0 {
		t.Fatal("the text alone shows no ink")
	}
	for _, mode := range []string{"terrain", "every"} {
		at, ties := crowdedCrew()
		if n := len(zoom.RestLight(mode, at, ties)); n < 20 {
			t.Fatalf("%s: the crew's light has %d faces, too few to crowd anything", mode, n)
		}
		tt := ui.NewTester(lightUnderText(mode), 1728, 1084)
		tt.SetScale(2)
		for frame := 1; frame <= 3; frame++ {
			tt.Frame()
			if got := inkOf(tt); got < want*98/100 {
				t.Errorf("%s light, frame %d: the text over it shows %d dark pixels, %d alone: letters are missing", mode, frame, got, want)
			}
		}
	}
}
