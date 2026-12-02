package app

import (
	"math"
	"testing"
)

// The lift the renderer's body text needs, by line height: 0 where MyGo already
// paints on Chrome's row, −1 where it paints one below (the shapes p1BodyLift
// exists for; parity/oracle/p1-baseline.mjs measures Chrome's side).
func TestP1TextLift(t *testing.T) {
	for _, tc := range []struct{ size, lh, want float32 }{
		// The 12px rows as measured off Chrome's picture before this file existed
		// (the ten-line table: 1px low at the even and fractional heights, equal at
		// 15/17/19). Other sizes: parity/oracle/p1-baseline.mjs, pixels against pixels.
		{12, 14, -1}, {12, 15, 0}, {12, 16, -1}, {12, 16.8, -1}, {12, 17, 0},
		{12, 17.6, -1}, {12, 18, -1}, {12, 19, 0}, {12, 20, -1}, {12, 24, -1},
	} {
		if got := p1TextLift(tc.size, tc.lh); math.Abs(float64(got-tc.want)) > 0.001 {
			t.Errorf("p1TextLift(%v, %v) = %v, want %v", tc.size, tc.lh, got, tc.want)
		}
	}
	// The rule is whole pixels: Chrome's baseline and MyGo's painted row are both
	// integers, so a lift is never a fraction (a fraction would blur the glyphs).
	for size := float32(9); size <= 30; size += 0.5 {
		for lh := size * 1.1; lh <= size*2; lh += 0.1 {
			if l := float64(p1TextLift(size, lh)); math.Abs(l-math.Round(l)) > 0.001 {
				t.Fatalf("p1TextLift(%v, %.2f) = %v is not a whole pixel", size, lh, l)
			}
		}
	}
}
