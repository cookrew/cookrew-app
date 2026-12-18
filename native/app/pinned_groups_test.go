package app

import (
	"slices"
	"testing"
)

func TestPinnedSplitsStackWithoutChangingTheSavedLayout(t *testing.T) {
	l := pdMove(pdDefault([]string{"a", "b"}), "b", pdTarget{Float: -1, Path: []int{0}, Zone: pdCenter}, 0, 0)
	root := pdMove(l, "b", pdTarget{Float: -1, Zone: pdRight}, 0, 0).Root
	for _, width := range []float64{290, 520} {
		groups, _ := pdLay(pdStackToFit(root, width), 0, 0, width, 500)
		if len(groups) != 2 || groups[0].W < pdGroupMinW || groups[1].W < pdGroupMinW {
			t.Fatalf("at %.0fpt: groups do not fit: %+v", width, groups)
		}
		stacked := groups[0].X == groups[1].X
		if stacked != (width == 290) || !slices.Equal(groups[1].Path, []int{1}) || root.Dir != pdRow {
			t.Fatalf("at %.0fpt: unexpected projection: stacked=%v, saved direction=%v, second path=%v", width, stacked, root.Dir, groups[1].Path)
		}
	}
}

func TestDockDefaultStacksEachCardAsItsOwnGroup(t *testing.T) {
	l := pdDefault([]string{"a", "b", "c"})
	if l.Root.Dir != pdCol || len(l.Root.Kids) != 3 {
		t.Fatalf("root: %+v", l.Root)
	}
	if got := pdTabsOf(l.Root); !slices.Equal(got, []string{"a", "b", "c"}) {
		t.Fatalf("tabs: %v", got)
	}
}

func TestDockDropOnAGroupsMiddleMakesItATab(t *testing.T) {
	l := pdDefault([]string{"a", "b", "c"})
	next := pdMove(l, "c", pdTarget{Float: -1, Path: []int{0}, Zone: pdCenter}, 0, 0)
	// a and c share the first group; b's stays: two groups, one over the other.
	if next.Root.Dir != pdCol || len(next.Root.Kids) != 2 {
		t.Fatalf("root: %+v", next.Root)
	}
	g := next.Root.Kids[0]
	if !slices.Equal(g.Tabs, []string{"a", "c"}) || g.Active != "c" {
		t.Fatalf("group: %+v", g)
	}
	if len(l.Root.Kids) != 3 {
		t.Fatal("the move changed the layout it was given")
	}
}

func TestDockDropOnAnEdgeSplitsTheGroup(t *testing.T) {
	l := pdMove(pdDefault([]string{"a", "b"}), "b", pdTarget{Float: -1, Path: []int{0}, Zone: pdCenter}, 0, 0)
	// One group a|b: b dragged to its right edge stands beside it.
	right := pdMove(l, "b", pdTarget{Float: -1, Path: nil, Zone: pdRight}, 0, 0)
	if right.Root.Dir != pdRow || len(right.Root.Kids) != 2 ||
		!slices.Equal(right.Root.Kids[0].Tabs, []string{"a"}) || !slices.Equal(right.Root.Kids[1].Tabs, []string{"b"}) {
		t.Fatalf("right: %+v", right.Root)
	}
	top := pdMove(l, "b", pdTarget{Float: -1, Path: nil, Zone: pdTop}, 0, 0)
	if top.Root.Dir != pdCol || !slices.Equal(top.Root.Kids[0].Tabs, []string{"b"}) {
		t.Fatalf("top: %+v", top.Root)
	}
}

func TestDockSplitTheSameWayJoinsTheParent(t *testing.T) {
	// a over b over c; c dropped under b: still three in one column, never a column in a column.
	l := pdDefault([]string{"a", "b", "c"})
	next := pdMove(l, "a", pdTarget{Float: -1, Path: []int{2}, Zone: pdBottom}, 0, 0)
	if next.Root.Dir != pdCol || len(next.Root.Kids) != 3 {
		t.Fatalf("root: %+v", next.Root)
	}
	if got := pdTabsOf(next.Root); !slices.Equal(got, []string{"b", "c", "a"}) {
		t.Fatalf("order: %v", got)
	}
	sum := 0.0
	for _, v := range next.Root.Sizes {
		sum += v
	}
	if sum < 0.999 || sum > 1.001 {
		t.Fatalf("shares: %v", next.Root.Sizes)
	}
}

func TestDockMoveOutFloatsAWindowAndDockBackReturnsIt(t *testing.T) {
	l := pdDefault([]string{"a", "b"})
	out := pdMove(l, "b", pdTarget{New: true, X: 40, Y: 60}, 360, 280)
	if len(out.Floats) != 1 || !slices.Equal(out.Floats[0].Root.Tabs, []string{"b"}) || out.Floats[0].X != 40 || out.Floats[0].W != 360 {
		t.Fatalf("floats: %+v", out.Floats)
	}
	if !out.Root.group() || !slices.Equal(out.Root.Tabs, []string{"a"}) {
		t.Fatalf("panel: %+v", out.Root)
	}
	// A tab of the panel dropped in the window joins it.
	both := pdMove(out, "a", pdTarget{Float: 0, Zone: pdCenter}, 0, 0)
	if len(both.Floats) != 0 || !slices.Equal(both.Root.Tabs, []string{"b", "a"}) {
		t.Fatalf("the emptied panel takes the window back: %+v", both)
	}
	back := pdDockBack(out, 0)
	if len(back.Floats) != 0 || !slices.Equal(pdTabsOf(back.Root), []string{"a", "b"}) {
		t.Fatalf("back: %+v", back)
	}
}

func TestDockFitFollowsThePins(t *testing.T) {
	l := pdMove(pdDefault([]string{"a", "b", "c"}), "c", pdTarget{Float: -1, Path: []int{0}, Zone: pdCenter}, 0, 0)
	// b unpinned, d pinned: b's group goes, d lands at the foot.
	next := pdFit(l, []string{"a", "c", "d"})
	if got := pdTabsOf(next.Root); !slices.Equal(got, []string{"a", "c", "d"}) {
		t.Fatalf("tabs: %v", got)
	}
	if next.Root.Dir != pdCol || len(next.Root.Kids) != 2 {
		t.Fatalf("root: %+v", next.Root)
	}
	// The active tab unpinned: the group shows its first.
	one := pdFit(l, []string{"a"})
	if !one.Root.group() || one.Root.Active != "a" {
		t.Fatalf("one: %+v", one.Root)
	}
}

func TestDockZoneAtPicksTheStripTheEdgesOrTheMiddle(t *testing.T) {
	g := pdBox{X: 0, Y: 0, W: 400, H: 326, Node: pdNode{Tabs: []string{"a", "b"}}}
	if z, i := pdZoneAt(g, 160, 10, 300); z != pdStrip || i != 1 {
		t.Fatalf("strip: %v %d", z, i)
	}
	cases := []struct {
		x, y float64
		want pdZone
	}{{20, 176, pdLeft}, {390, 176, pdRight}, {200, 40, pdTop}, {200, 320, pdBottom}, {200, 176, pdCenter}}
	for _, c := range cases {
		if z, _ := pdZoneAt(g, c.x, c.y, 300); z != c.want {
			t.Fatalf("(%v,%v): %v, want %v", c.x, c.y, z, c.want)
		}
	}
}

func TestDockLayAndResize(t *testing.T) {
	l := pdMove(pdDefault([]string{"a", "b"}), "b", pdTarget{Float: -1, Path: []int{0}, Zone: pdRight}, 0, 0)
	groups, sashes := pdLay(l.Root, 0, 0, 600, 400)
	if len(groups) != 2 || len(sashes) != 1 || sashes[0].Dir != pdRow {
		t.Fatalf("groups %+v sashes %+v", groups, sashes)
	}
	r := pdResize(l, -1, sashes[0].Path, sashes[0].I, 0.7, 0.1)
	if g, _ := pdLay(r.Root, 0, 0, 600, 400); g[0].W < 419 || g[0].W > 421 {
		t.Fatalf("resized: %+v", g)
	}
	if pdMinW(l.Root) != 2*pdGroupMinW {
		t.Fatalf("min width: %v", pdMinW(l.Root))
	}
}
