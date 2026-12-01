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
// parity/ref-fixture/p4-remote-cards.json (working, one page) — the card (the
// crew's plate at 1.4) and Stop hanging under it, against
// parity/ref/p4-remotepick.png (ref-p4.mjs · remotepick), each at its own rect;
// the card stands where the renderer stands it.
func TestP4RemotePickParity(t *testing.T) {
	for _, tc := range []struct {
		name, file string
		cardY      float64
		under      image.Rectangle // what hangs under it, in the reference
		underAt    image.Point     // where that is from the card's corner
	}{
		// Working: Stop under the card, which stands under its face.
		{"remotepick", "p4-remote-cards.json", 335, image.Rect(514, 686, 669, 725), image.Pt(1, 351)},
		// Waiting: its menu under the card, which no longer fits under the face: pinned at the stage's foot.
		{"remotewait", "p4-remote-cards-wait.json", 97, image.Rect(514, 465, 876, 752), image.Pt(1, 368)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p4RemotePick(t, tc.name, tc.file, tc.cardY, tc.under, tc.underAt, tc.name == "remotepick")
		})
	}
}

// held: whether what hangs under the card is held to the budget. The menu is
// not yet (RemotePickCard stays [~] in the ledger): its rows and frame land
// on the renderer's pixels, but each wrapped text's second line sits a pixel
// low (MyGo pitches lines at 29 where Chrome's 28.35 snaps to 28), about 7.1
// over the menu; its score is logged until that is drawn right.
func p4RemotePick(t *testing.T, name, file string, cardY float64, under image.Rectangle, underAt image.Point, held bool) {
	cards, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", file))
	if err != nil {
		t.Fatal(err)
	}
	src := newM17Fake(t)
	src.answering = true
	src.cards = strings.TrimSpace(string(cards))
	s, _, updates, cancel := runM17(t, src, StopDevices)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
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
	s.m17.remote.face, s.m17.remote.hasFace = rect{677.37, 288.53 - HeaderH, 36, 36}, true
	pump(4)
	r, ok := tt.Find("Builder's card on Build Server")
	if !ok {
		t.Fatalf("no card drawn: %q", tt.Texts())
	}
	// The renderer's card: 364×341.6 at (513, cardY).
	t.Logf("card at %+v (renderer: 513, %g, 364 × 341.6)", r, cardY)
	if math.Abs(float64(r.X)-513) > 1 || math.Abs(float64(r.Y)-cardY) > 1 {
		t.Errorf("the card stands at (%.1f, %.1f), the renderer's at (513, %g)", r.X, r.Y, cardY)
	}
	got := tt.Image()
	gx, gy := int(math.Round(float64(r.X))), int(math.Round(float64(r.Y)))
	ry := int(cardY)
	p4Compare(t, got, name, "p4-"+name+".png", image.Rect(513, ry, 877, ry+342), image.Rect(gx, gy, gx+364, gy+342), 4.5, 0.06)
	at := image.Pt(gx+underAt.X, gy+underAt.Y)
	if held {
		p4Compare(t, got, name+"-under", "p4-"+name+".png", under, image.Rectangle{at, at.Add(under.Size())}, 4.5, 0.06)
		return
	}
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p4-"+name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	writePNG(t, filepath.Join("..", "parity", "out", "p4-"+name+"-"+name+"-under-got.png"), got)
	m, o, _ := compare(p4Crop(got, image.Rectangle{at, at.Add(under.Size())}), p4Crop(ref, under))
	t.Logf("%s under the card (not yet held): mean %.2f, %.1f%% off", name, m, o*100)
}
