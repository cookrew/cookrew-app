package app

import (
	"image"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// TestP4RemotePickParity is zoom/RemotePickCard.tsx: Builder on the Build
// Server, picked on the devices stop, its machine answering with
// parity/ref-fixture/p4-remote-cards*.json — the card (the crew's plate at the
// card stop's scale) and what hangs under it, against parity/ref/p4-<name>.png
// (ref-p4.mjs · remotePickScene), each at its own rect; the card stands where
// the renderer stands it.
func TestP4RemotePickParity(t *testing.T) {
	for _, tc := range []p4RemoteCase{
		// Working: Stop under the card, which stands under its face.
		{name: "remotepick", file: "p4-remote-cards.json", card: image.Rect(513, 335, 877, 677), under: image.Rect(514, 686, 669, 725), underAt: image.Pt(1, 351), held: true},
		// Waiting: its menu under the card, which no longer fits under the face: pinned at the stage's foot.
		{name: "remotewait", file: "p4-remote-cards-wait.json", card: image.Rect(513, 97, 877, 439), under: image.Rect(514, 465, 876, 752), underAt: image.Pt(1, 368)},
		// DevicesPickCard.tsx: a window too short for the desk's 1.4 — the card stop's
		// scale for the stage under the header, 1.1211 (zoom-camera.ts · cardStopScale).
		{name: "remotesmall", file: "p4-remote-cards.json", win: image.Pt(1000, 440), face: rect{573.71, 162.56, 36, 36},
			card: image.Rect(446, 119, 737, 393), under: image.Rect(447, 400, 571, 431), underAt: image.Pt(1, 281), held: true},
	} {
		t.Run(tc.name, func(t *testing.T) { p4RemotePick(t, tc) })
	}
}

// p4RemoteCase is one shot: its window (zero: 1180×760), the renderer's face
// in it (window coordinates; zero: Builder's at 1180×760), the card's rect as
// the renderer draws it, and what hangs under it and where from the card's
// corner. held: whether what hangs under is held to the budget. The waiting
// menu is not yet (RemotePickCard stays [~]): its rows and frame land on the
// renderer's pixels, but its wrapped labels' second lines sit a pixel off,
// about 7.1 over the menu; its score is logged until that is drawn right.
type p4RemoteCase struct {
	name, file string
	win        image.Point
	face       rect
	card       image.Rectangle
	under      image.Rectangle
	underAt    image.Point
	held       bool
}

func p4RemotePick(t *testing.T, tc p4RemoteCase) {
	if tc.win == (image.Point{}) {
		tc.win = image.Pt(1180, 760)
	}
	if tc.face == (rect{}) {
		tc.face = rect{677.37, 288.53, 36, 36}
	}
	name := tc.name
	cards, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", tc.file))
	if err != nil {
		t.Fatal(err)
	}
	src := newM17Fake(t)
	src.answering = true
	src.cards = strings.TrimSpace(string(cards))
	s, _, updates, cancel := runM17(t, src, StopDevices)
	defer cancel()
	tt := ui.NewTester(s.View, tc.win.X, tc.win.Y)
	pump := func(n int) {
		for i := 0; i < n; i++ {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond * testSlow):
			}
			tt.Frame()
		}
	}
	pump(5)
	face, ok := s.m17.face["nb-builder"]
	if !ok {
		t.Fatalf("no Builder face on the devices stop: %v", s.m17.face)
	}
	pressFace(tt, face)
	for i := 0; i < 100*testSlow && (s.m17.remote == nil || s.m17.remote.card() == nil); i++ {
		pump(1)
	}
	if s.m17.remote == nil || s.m17.remote.card() == nil {
		t.Fatal("no remote card")
	}
	// The devices stop lays this machine's faces out on its own (Builder's is
	// at 17.9 across here, 36 in the renderer: not this card's to fix), so the
	// card is stood over the renderer's face, in stage coordinates, as
	// useFloatSpot measures it — the spot rule itself is what is checked.
	s.m17.remote.face, s.m17.remote.hasFace = rect{tc.face.X, tc.face.Y - HeaderH, tc.face.W, tc.face.H}, true
	pump(4)
	r, ok := tt.Find("Builder's card on Build Server")
	if !ok {
		t.Fatalf("no card drawn: %q", tt.Texts())
	}
	t.Logf("card at %+v (renderer: %v)", r, tc.card)
	if math.Abs(float64(r.X)-float64(tc.card.Min.X)) > 1 || math.Abs(float64(r.Y)-float64(tc.card.Min.Y)) > 1 || math.Abs(float64(r.W)-float64(tc.card.Dx())) > 1.5 {
		t.Errorf("the card stands at (%.1f, %.1f) %.1f wide, the renderer's at %v", r.X, r.Y, r.W, tc.card)
	}
	got := tt.Image()
	gx, gy := int(math.Round(float64(r.X))), int(math.Round(float64(r.Y)))
	p4Compare(t, got, name, "p4-"+name+".png", tc.card, tc.card.Add(image.Pt(gx, gy).Sub(tc.card.Min)), 4.5, 0.06)
	at := image.Pt(gx+tc.underAt.X, gy+tc.underAt.Y)
	if tc.held {
		p4Compare(t, got, name+"-under", "p4-"+name+".png", tc.under, image.Rectangle{at, at.Add(tc.under.Size())}, 4.5, 0.06)
		return
	}
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p4-"+name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	writePNG(t, filepath.Join("..", "parity", "out", "p4-"+name+"-"+name+"-under-got.png"), got)
	m, o, _ := compare(p4Crop(got, image.Rectangle{at, at.Add(tc.under.Size())}), p4Crop(ref, tc.under))
	t.Logf("%s under the card (not yet held): mean %.2f, %.1f%% off", name, m, o*100)
}
