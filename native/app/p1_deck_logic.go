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

// p1PagerWindow is pagerWindow: [from, to) of the agents the pager shows.
func p1PagerWindow(count, current, max int) (from, to int) {
	if count <= max {
		return 0, count
	}
	from = int(math.Max(0, math.Min(float64(count-max), float64(current-max/2))))
	return from, from + max
}

// p1PagerEdge is pagerEdge: 2 at a cut edge, 1 next to it, 0 elsewhere.
func p1PagerEdge(i, from, to, count int) int {
	d := math.Inf(1)
	if from > 0 {
		d = float64(i - from)
	}
	if to < count {
		d = math.Min(d, float64(to-1-i))
	}
	switch d {
	case 0:
		return 2
	case 1:
		return 1
	}
	return 0
}
