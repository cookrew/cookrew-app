package app

import "testing"

// DeckPager's window (deck.ts · pagerWindow, pagerEdge): a phone shows 7 of a long
// crew round the one in front, the two at each cut edge shrunk.
func TestPagerWindow(t *testing.T) {
	cases := []struct {
		count, current, most int
		want                 pagerSpan
	}{
		{4, 2, 7, pagerSpan{0, 4}},
		{31, 0, 7, pagerSpan{0, 7}},
		{31, 15, 7, pagerSpan{12, 19}},
		{31, 30, 7, pagerSpan{24, 31}},
	}
	for _, c := range cases {
		if got := pagerWindow(c.count, c.current, c.most); got != c.want {
			t.Errorf("pagerWindow(%d, %d, %d) = %v, want %v", c.count, c.current, c.most, got, c.want)
		}
	}
	win := pagerSpan{12, 19}
	for i, want := range map[int]int{12: 2, 13: 1, 14: 0, 17: 1, 18: 2} {
		if got := pagerEdge(i, win, 31); got != want {
			t.Errorf("pagerEdge(%d) = %d, want %d", i, got, want)
		}
	}
	// Uncut ends do not shrink.
	if got := pagerEdge(0, pagerSpan{0, 7}, 31); got != 0 {
		t.Errorf("the first agent at an uncut end shrank: %d", got)
	}
}

// A long crew on a phone: seven dots, no arrows (deck.css @media 700).
func TestPagerGroups(t *testing.T) {
	deck := []deckCard{{kind: "agent", id: "a"}, {kind: "sub"}, {kind: "agent", id: "b"}, {kind: "sub"}, {kind: "sub"}}
	groups, current := pagerGroups(deck, 4)
	if len(groups) != 2 || current != 1 || len(groups[1].subs) != 2 || groups[1].owner != 2 {
		t.Fatalf("groups %+v current %d", groups, current)
	}
}

// A phone's artifacts row: 104 cards while three fit, narrower on a 360 phone so three still do.
func TestArtPhoneCardW(t *testing.T) {
	if got := artPhoneCardW(352); got != 104 {
		t.Errorf("a 390 phone's row: %v, want 104", got)
	}
	// A 360 phone: sheet 344, row 342, list 322 → (322-24)/3.
	if got, want := artPhoneCardW(322), float32(322-24)/3; got != want {
		t.Errorf("a 360 phone's row: %v, want %v", got, want)
	}
	if w := 3*artPhoneCardW(322) + 2*10 + 4; w > 322 {
		t.Errorf("three cards and their gaps take %v of 322", w)
	}
}
