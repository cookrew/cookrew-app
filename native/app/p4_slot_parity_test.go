package app

import (
	"image"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p4SlotDraw draws the sealed slot (ref-p4.mjs · slot, setslot) at the width a
// note gives it: 320 of paper, the block 296 wide in its 12 DIP side padding.
func p4SlotDraw(t *testing.T, v p4Slot) *ui.Tester {
	t.Helper()
	RegisterFonts()
	k := InkOf("ink", false)
	s := &Store{}
	view := func(c *ui.Context) {
		ui.Box(c).Fill().Background(k.Card).Padding(8, 12).Children(func() {
			s.p4SecretSlot(c, k, v)
		})
	}
	tester := ui.NewTester(view, 320, 123)
	tester.Frame()
	return tester
}

func TestP4SecretSlotParity(t *testing.T) {
	for _, tc := range []struct {
		name string
		view p4Slot
	}{
		{"slot", p4Slot{Name: "openai-key"}},
		{"setslot", p4Slot{Name: "openai-key", Entry: &source.SecretListing{Name: "openai-key",
			UpdatedAt: float64(time.Date(2026, 11, 29, 13, 49, 0, 0, time.Local).UnixMilli()), Served: true}, Served: true}},
	} {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			got := p4SlotDraw(t, tc.view).Image()
			// The reference's block sits at (72, 219) in its clip, 296×107.
			p4Compare(t, got, tc.name, "p4-"+tc.name+".png", image.Rect(12, 8, 308, 115), image.Rect(12, 8, 308, 115), 4.5, 0.06)
		})
	}
}
