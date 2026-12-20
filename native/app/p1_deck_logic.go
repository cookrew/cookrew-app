package app

import "math"

// stage/deck.ts's pure half (P1): which way a released drag settles, where a
// card stands for its offset, and which agents the pager shows.
// Oracle: parity/oracle/p1-deck.mjs.

const (
	p1DeckGap      = 16.0 // DECK_GAP: px between a card and its neighbour
	p1DeckSettleMs = 360  // DECK_SETTLE_MS (deck.css · .cr-deck-sheet)
	p1FlickPxMs    = 0.45 // FLICK_PX_MS
)

// p1SettleStep is settleStep: -1 back a card, +1 on a card, 0 stay; drag is in
// card widths (negative towards the next), flick the fast release's sign.
func p1SettleStep(drag float64, flick, at, count int) int {
	reach := -drag - float64(flick)*0.5
	want := 0
	if math.Abs(reach) >= 0.5 {
		want = 1
		if reach < 0 {
			want = -1
		}
	}
	if want == 0 || at+want < 0 || at+want > count-1 {
		return 0
	}
	return want
}

// p1SheetPose is sheetPose: the card's x for its offset from the one shown
// (offset·width + offset·gap), and whether it is drawn at all (not past 1.05).
func p1SheetPose(offset, width float64) (x float64, shown bool) {
	return offset*width + offset*p1DeckGap, math.Abs(offset) <= 1.05
}
