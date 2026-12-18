package app

import (
	"slices"
)

// THE PINNED ARTIFACTS AS VS CODE'S EDITOR GROUPS (owner 12-10: 「pinned artifacts改成可以移出，
// 可以分tab，可以上下贴合两份，可以左右贴合，类似于vscode的窗口那样」).
//
// The panel holds a tree: a leaf is a GROUP (its cards as tabs, one shown), a
// branch a SPLIT of its kids side by side ("row") or one over another ("col"),
// each kid a share of the room. A card dragged by its tab lands as a tab of a
// group (its middle or its tab strip), or beside a group (one of its four
// edges), splitting it; dragged out of the panel it floats as a window of its
// own over the stage, which takes tabs and splits the same way.
//
// This file is the arithmetic, kept pure and immutable: every operation returns
// a new tree. The panel draws it in rail_dock.go.

const (
	pdRow = "row" // kids left to right
	pdCol = "col" // kids top to bottom

	// pdTabH is a group's tab strip.
	pdTabH = 26.0
	// pdTabMaxW, pdTabMinW bound a tab: a strip too narrow for all of them squeezes them.
	pdTabMaxW = 150.0
	pdTabMinW = 44.0
	// pdGroupMinW is the narrowest a group goes: the panel widens to keep its columns at least this.
	pdGroupMinW = 220.0
	// pdGroupMinH is the shortest a group goes before a sash stops.
	pdGroupMinH = 90.0
	// pdEdge is how far into a group (its share of the side) an edge drop reaches.
	pdEdge = 0.25
	// pdMoving stands in a moved tab's old place while it is put in its new one.
	pdMoving = "\x00moving"
)

// pdNode is a group (Dir "") or a split.
type pdNode struct {
	Dir    string    `json:"dir,omitempty"`
	Kids   []pdNode  `json:"kids,omitempty"`
	Sizes  []float64 `json:"sizes,omitempty"`
	Tabs   []string  `json:"tabs,omitempty"`
	Active string    `json:"active,omitempty"`
}

// pdFloat is a group window moved out of the panel, in the stage's points.
type pdFloat struct {
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	W    float64 `json:"w"`
	H    float64 `json:"h"`
	Root pdNode  `json:"root"`
}

// pdLayout is the panel's tree and the windows moved out of it.
type pdLayout struct {
	Root   pdNode    `json:"root"`
	Floats []pdFloat `json:"floats,omitempty"`
}

func (n pdNode) group() bool { return n.Dir == "" }

// clone is n with nothing shared.
func (n pdNode) clone() pdNode {
	out := pdNode{Dir: n.Dir, Active: n.Active, Tabs: slices.Clone(n.Tabs), Sizes: slices.Clone(n.Sizes)}
	if len(n.Kids) > 0 {
		out.Kids = make([]pdNode, len(n.Kids))
		for i, k := range n.Kids {
			out.Kids[i] = k.clone()
		}
	}
	return out
}

func (l pdLayout) clone() pdLayout {
	out := pdLayout{Root: l.Root.clone()}
	for _, f := range l.Floats {
		out.Floats = append(out.Floats, pdFloat{X: f.X, Y: f.Y, W: f.W, H: f.H, Root: f.Root.clone()})
	}
	return out
}

// pdDefault is the panel as it was before groups: each card its own group, one under another.
func pdDefault(ids []string) pdLayout {
	switch len(ids) {
	case 0:
		return pdLayout{}
	case 1:
		return pdLayout{Root: pdNode{Tabs: []string{ids[0]}, Active: ids[0]}}
	}
	root := pdNode{Dir: pdCol}
	for _, id := range ids {
		root.Kids = append(root.Kids, pdNode{Tabs: []string{id}, Active: id})
	}
	root.Sizes = evenShares(len(ids))
	return pdLayout{Root: root}
}

func evenShares(n int) []float64 {
	out := make([]float64, n)
	for i := range out {
		out[i] = 1 / float64(n)
	}
	return out
}

// pdTabsOf is every tab under n, in reading order.
func pdTabsOf(n pdNode) []string {
	if n.group() {
		return slices.Clone(n.Tabs)
	}
	var out []string
	for _, k := range n.Kids {
		out = append(out, pdTabsOf(k)...)
	}
	return out
}

// pdAllTabs is every tab of the layout, the panel's first.
func pdAllTabs(l pdLayout) []string {
	out := pdTabsOf(l.Root)
	for _, f := range l.Floats {
		out = append(out, pdTabsOf(f.Root)...)
	}
	return out
}

// pdFit is l holding exactly ids: tabs no longer there dropped, a tab held
// twice kept once, empty groups and floats gone, splits of one kid collapsed,
// a split inside a split the same way merged into it, shares summing to 1; a
// card not yet in it lands as a new group at the panel's foot.
func pdFit(l pdLayout, ids []string) pdLayout {
	want := make(map[string]bool, len(ids))
	for _, id := range ids {
		want[id] = true
	}
	seen := make(map[string]bool, len(ids))
	out := pdLayout{}
	root, ok := pdPrune(l.Root, want, seen)
	if ok {
		out.Root = root
	}
	for _, f := range l.Floats {
		if r, ok := pdPrune(f.Root, want, seen); ok {
			out.Floats = append(out.Floats, pdFloat{X: f.X, Y: f.Y, W: f.W, H: f.H, Root: r})
		}
	}
	for _, id := range ids {
		if !seen[id] {
			out.Root = pdAppend(out.Root, ok, id)
			ok = true
		}
	}
	if !ok && len(out.Floats) > 0 {
		// Nothing left in the panel: the first window docks back, so the panel is never empty while windows float.
		out.Root, out.Floats = out.Floats[0].Root, out.Floats[1:]
	}
	return out
}

// pdAppend is root with a new group of id at its foot (root empty: that group alone).
func pdAppend(root pdNode, has bool, id string) pdNode {
	g := pdNode{Tabs: []string{id}, Active: id}
	if !has {
		return g
	}
	if root.Dir == pdCol {
		next := root.clone()
		n := float64(len(next.Kids))
		for i := range next.Sizes {
			next.Sizes[i] *= n / (n + 1)
		}
		next.Kids = append(next.Kids, g)
		next.Sizes = append(next.Sizes, 1/(n+1))
		return next
	}
	return pdNode{Dir: pdCol, Kids: []pdNode{root.clone(), g}, Sizes: []float64{0.5, 0.5}}
}

// pdPrune is n holding only wanted tabs not yet seen, tidied; false when nothing is left of it.
func pdPrune(n pdNode, want, seen map[string]bool) (pdNode, bool) {
	if n.group() {
		g := pdNode{Active: n.Active}
		for _, id := range n.Tabs {
			if want[id] && !seen[id] {
				seen[id] = true
				g.Tabs = append(g.Tabs, id)
			}
		}
		if len(g.Tabs) == 0 {
			return pdNode{}, false
		}
		if !slices.Contains(g.Tabs, g.Active) {
			g.Active = g.Tabs[0]
		}
		return g, true
	}
	dir := n.Dir
	if dir != pdRow {
		dir = pdCol
	}
	out := pdNode{Dir: dir}
	for i, k := range n.Kids {
		kept, ok := pdPrune(k, want, seen)
		if !ok {
			continue
		}
		share := 1.0
		if i < len(n.Sizes) && n.Sizes[i] > 0 {
			share = n.Sizes[i]
		}
		if !kept.group() && kept.Dir == dir {
			// The same way as its parent: its kids join the parent's, sharing its share.
			for j, kk := range kept.Kids {
				out.Kids = append(out.Kids, kk)
				out.Sizes = append(out.Sizes, share*kept.Sizes[j])
			}
			continue
		}
		out.Kids = append(out.Kids, kept)
		out.Sizes = append(out.Sizes, share)
	}
	switch len(out.Kids) {
	case 0:
		return pdNode{}, false
	case 1:
		return out.Kids[0], true
	}
	out.Sizes = normShares(out.Sizes)
	return out, true
}

func normShares(s []float64) []float64 {
	sum := 0.0
	for _, v := range s {
		sum += v
	}
	out := make([]float64, len(s))
	for i, v := range s {
		if sum <= 0 {
			out[i] = 1 / float64(len(s))
		} else {
			out[i] = v / sum
		}
	}
	return out
}

// pdZone is where on a group a tab is let go.
type pdZone int

const (
	pdCenter pdZone = iota // a tab of the group, after its others
	pdLeft
	pdRight
	pdTop
	pdBottom
	pdStrip // a tab of the group, at Index in its strip
)

// pdTarget is a drop: on a group (Float -1 for the panel, else the window's
// index; Path the group's kid indices from the root), or a new window (New) at
// X, Y in the stage.
type pdTarget struct {
	Float int
	Path  []int
	Zone  pdZone
	Index int
	New   bool
	X, Y  float64
}

// pdMove is l with tab id moved to t (a new layout; l untouched). A move
// that lands nowhere it can is l as it was.
func pdMove(l pdLayout, id string, t pdTarget, newW, newH float64) pdLayout {
	if !slices.Contains(pdAllTabs(l), id) {
		return l.clone()
	}
	next := l.clone()
	// Its old place keeps a stand-in, so the target's path still points where it did.
	next.Root = pdRename(next.Root, id, pdMoving)
	for i := range next.Floats {
		next.Floats[i].Root = pdRename(next.Floats[i].Root, id, pdMoving)
	}
	if t.New {
		next.Floats = append(next.Floats, pdFloat{X: t.X, Y: t.Y, W: newW, H: newH, Root: pdNode{Tabs: []string{id}, Active: id}})
	} else {
		root := &next.Root
		if t.Float >= 0 {
			if t.Float >= len(next.Floats) {
				return l.clone()
			}
			root = &next.Floats[t.Float].Root
		}
		placed, ok := pdPlace(*root, t.Path, id, t.Zone, t.Index)
		if !ok {
			return l.clone()
		}
		*root = placed
	}
	return pdFit(next, pdWithout(pdAllTabs(next), pdMoving))
}

func pdWithout(ids []string, drop string) []string {
	return slices.DeleteFunc(ids, func(s string) bool { return s == drop })
}

// pdRename is n with tab from called to (Active follows).
func pdRename(n pdNode, from, to string) pdNode {
	out := n.clone()
	if out.group() {
		for i, id := range out.Tabs {
			if id == from {
				out.Tabs[i] = to
			}
		}
		if out.Active == from {
			out.Active = to
		}
		return out
	}
	for i := range out.Kids {
		out.Kids[i] = pdRename(out.Kids[i], from, to)
	}
	return out
}

// pdPlace is n with id put at the group at path, as zone says.
func pdPlace(n pdNode, path []int, id string, zone pdZone, index int) (pdNode, bool) {
	if len(path) > 0 {
		if n.group() || path[0] < 0 || path[0] >= len(n.Kids) {
			return n, false
		}
		kid, ok := pdPlace(n.Kids[path[0]], path[1:], id, zone, index)
		if !ok {
			return n, false
		}
		out := n.clone()
		out.Kids[path[0]] = kid
		return out, true
	}
	if !n.group() {
		return n, false
	}
	g := n.clone()
	fresh := pdNode{Tabs: []string{id}, Active: id}
	switch zone {
	case pdCenter:
		g.Tabs = append(g.Tabs, id)
	case pdStrip:
		g.Tabs = slices.Insert(g.Tabs, clampInt(index, 0, len(g.Tabs)), id)
	case pdLeft:
		return pdNode{Dir: pdRow, Kids: []pdNode{fresh, g}, Sizes: []float64{0.5, 0.5}}, true
	case pdRight:
		return pdNode{Dir: pdRow, Kids: []pdNode{g, fresh}, Sizes: []float64{0.5, 0.5}}, true
	case pdTop:
		return pdNode{Dir: pdCol, Kids: []pdNode{fresh, g}, Sizes: []float64{0.5, 0.5}}, true
	case pdBottom:
		return pdNode{Dir: pdCol, Kids: []pdNode{g, fresh}, Sizes: []float64{0.5, 0.5}}, true
	default:
		return n, false
	}
	g.Active = id
	return g, true
}

// pdActivate is l with id the shown tab of its group.
func pdActivate(l pdLayout, id string) pdLayout {
	next := l.clone()
	next.Root = pdSetActive(next.Root, id)
	for i := range next.Floats {
		next.Floats[i].Root = pdSetActive(next.Floats[i].Root, id)
	}
	return next
}

func pdSetActive(n pdNode, id string) pdNode {
	if n.group() {
		if slices.Contains(n.Tabs, id) {
			n.Active = id
		}
		return n
	}
	for i := range n.Kids {
		n.Kids[i] = pdSetActive(n.Kids[i], id)
	}
	return n
}

// pdResize is l with the sash after kid i of the split at path (in the panel, or float f) moved so
// kid i takes share of the pair's room, each of the two keeping at least least of it.
func pdResize(l pdLayout, f int, path []int, i int, share, least float64) pdLayout {
	next := l.clone()
	root := &next.Root
	if f >= 0 {
		if f >= len(next.Floats) {
			return next
		}
		root = &next.Floats[f].Root
	}
	n := root
	for _, p := range path {
		if n.group() || p < 0 || p >= len(n.Kids) {
			return l.clone()
		}
		n = &n.Kids[p]
	}
	if n.group() || i < 0 || i+1 >= len(n.Kids) || len(n.Sizes) != len(n.Kids) {
		return l.clone()
	}
	pair := n.Sizes[i] + n.Sizes[i+1]
	lo, hi := least*pair, pair-least*pair
	if lo > hi {
		return l.clone()
	}
	v := max(lo, min(hi, share*pair))
	n.Sizes[i], n.Sizes[i+1] = v, pair-v
	return next
}

// pdDockBack is l with window f's groups joined to the panel's foot.
func pdDockBack(l pdLayout, f int) pdLayout {
	if f < 0 || f >= len(l.Floats) {
		return l.clone()
	}
	next := l.clone()
	win := next.Floats[f].Root
	next.Floats = slices.Delete(next.Floats, f, f+1)
	next.Root = pdNode{Dir: pdCol, Kids: []pdNode{next.Root, win}, Sizes: []float64{0.5, 0.5}}
	return pdFit(next, pdAllTabs(next))
}

// pdFlat is l with its windows joined to the panel (a phone has no room for windows).
func pdFlat(l pdLayout) pdLayout {
	next := l.clone()
	for len(next.Floats) > 0 {
		next = pdDockBack(next, 0)
	}
	return next
}

// pdMinW is the narrowest n lays out at, its groups no narrower than pdGroupMinW.
func pdMinW(n pdNode) float64 {
	if n.group() {
		return pdGroupMinW
	}
	w := 0.0
	for _, k := range n.Kids {
		if n.Dir == pdRow {
			w += pdMinW(k)
		} else {
			w = max(w, pdMinW(k))
		}
	}
	return w
}

// pdStackToFit shows side-by-side splits as stacked groups when their saved
// shares cannot fit the panel. Paths and the saved split tree stay unchanged.
func pdStackToFit(n pdNode, width float64) pdNode {
	if n.group() {
		return n
	}
	sizes := n.Sizes
	if len(sizes) != len(n.Kids) {
		sizes = evenShares(len(n.Kids))
	}
	if n.Dir == pdRow {
		for i, child := range n.Kids {
			if sizes[i]*width < pdMinW(child) {
				n.Dir = pdCol
				break
			}
		}
	}
	kids := make([]pdNode, len(n.Kids))
	for i, child := range n.Kids {
		childWidth := width
		if n.Dir == pdRow {
			childWidth *= sizes[i]
		}
		kids[i] = pdStackToFit(child, childWidth)
	}
	n.Kids = kids
	return n
}

// pdBox is a group or a sash laid out, in its root's points.
type pdBox struct {
	Path       []int
	X, Y, W, H float64
	Node       pdNode
}

// pdSash is the line between kid I and I+1 of the split at Path.
type pdSash struct {
	Path       []int
	I          int
	Dir        string
	X, Y, W, H float64
	// From, Room are the pair's start and length along the split, for a drag's share.
	From, Room float64
}

// pdLay lays n out in x, y, w×h: its groups and its sashes.
func pdLay(n pdNode, x, y, w, h float64) ([]pdBox, []pdSash) {
	var groups []pdBox
	var sashes []pdSash
	var walk func(n pdNode, path []int, x, y, w, h float64)
	walk = func(n pdNode, path []int, x, y, w, h float64) {
		if n.group() {
			groups = append(groups, pdBox{Path: slices.Clone(path), X: x, Y: y, W: w, H: h, Node: n})
			return
		}
		sizes := n.Sizes
		if len(sizes) != len(n.Kids) {
			sizes = evenShares(len(n.Kids))
		}
		at := 0.0
		for i, k := range n.Kids {
			kp := append(slices.Clone(path), i)
			if n.Dir == pdRow {
				kw := w * sizes[i]
				walk(k, kp, x+at, y, kw, h)
				if i+1 < len(n.Kids) {
					pair := w * (sizes[i] + sizes[i+1])
					sashes = append(sashes, pdSash{Path: slices.Clone(path), I: i, Dir: pdRow, X: x + at + kw, Y: y, W: 0, H: h, From: x + at, Room: pair})
				}
				at += kw
				continue
			}
			kh := h * sizes[i]
			walk(k, kp, x, y+at, w, kh)
			if i+1 < len(n.Kids) {
				pair := h * (sizes[i] + sizes[i+1])
				sashes = append(sashes, pdSash{Path: slices.Clone(path), I: i, Dir: pdCol, X: x, Y: y + at + kh, W: w, H: 0, From: y + at, Room: pair})
			}
			at += kh
		}
	}
	walk(n, nil, x, y, w, h)
	return groups, sashes
}

// pdTabW is each tab's width in a strip w wide (room left for actions) holding n tabs.
func pdTabW(n int, room float64) float64 {
	if n <= 0 {
		return 0
	}
	return max(pdTabMinW, min(pdTabMaxW, room/float64(n)))
}

// pdZoneAt is where a pointer at px, py over group box g lets a tab go: a
// slot in its strip, one of its four edges (the nearest, within pdEdge of
// it), or its middle. tabRoom is the strip's width for tabs.
func pdZoneAt(g pdBox, px, py, tabRoom float64) (pdZone, int) {
	if py < g.Y+pdTabH {
		tw := pdTabW(len(g.Node.Tabs), tabRoom)
		i := int((px - g.X + tw/2) / tw)
		return pdStrip, clampInt(i, 0, len(g.Node.Tabs))
	}
	bodyY, bodyH := g.Y+pdTabH, g.H-pdTabH
	fx, fy := (px-g.X)/g.W, (py-bodyY)/max(1, bodyH)
	best, zone := pdEdge, pdCenter
	for _, e := range []struct {
		d float64
		z pdZone
	}{{fx, pdLeft}, {1 - fx, pdRight}, {fy, pdTop}, {1 - fy, pdBottom}} {
		if e.d < best {
			best, zone = e.d, e.z
		}
	}
	return zone, 0
}

// pdZoneRect is the part of group box g a drop into zone fills, for its preview.
func pdZoneRect(g pdBox, z pdZone) (x, y, w, h float64) {
	switch z {
	case pdLeft:
		return g.X, g.Y, g.W / 2, g.H
	case pdRight:
		return g.X + g.W/2, g.Y, g.W / 2, g.H
	case pdTop:
		return g.X, g.Y, g.W, g.H / 2
	case pdBottom:
		return g.X, g.Y + g.H/2, g.W, g.H / 2
	}
	return g.X, g.Y, g.W, g.H
}
