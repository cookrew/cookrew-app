// Package zoom is the zoom view's geometry, ported from
// src/renderer/src/zoom/zoom-layout.ts (and the pieces of agents-group.tsx
// and zoom-camera.ts it needs). Pure: the TS is the oracle
// (layout_oracle_test.go runs both on the same cases and wants equal answers).
//
// Scene units are around the workspace's centre; a camera (S, Ox, Oy) maps a
// scene point p to the screen at (Ox + p.X*S, Oy + p.Y*S).
package zoom

import (
	"math"
	"sort"
)

type Pos struct{ X, Y float64 }

type Box struct{ W, H, CY float64 }

type Agent struct {
	ID   string
	Orch bool
}

type Item struct {
	ID     string
	Owners []string
}

type Tie struct{ A, B string }

const (
	COL = 200
	ROW = 175
	SWS = 0.62
	// TILE is a workspace's tile in a mark's units (left, top, w, h).
	TileLeft, TileTop, TileW, TileH = -112.0, -174.0, 430.0, 486.0
	TileSplit                       = 98
)

var Bench = struct{ Top, Bottom float64 }{-88, 60}

// agents-group.tsx
const (
	GroupFace     = 36
	GroupGap      = 6
	GroupStep     = GroupFace + GroupGap
	GroupSealGap  = 8
	GroupSealRoom = 30
)

func GroupFade(d float64, shown float64) float64 {
	past := 0.0
	if d < 0 {
		past = -d
	} else if d > shown-1 {
		past = d - (shown - 1)
	}
	return math.Max(0, math.Min(1, 1-past*1.4))
}

func GroupFits(room float64) int {
	return max(1, int(math.Floor((room-GroupSealRoom-GroupFace)/GroupStep))+1)
}

// ── a phone's tile ──────────────────────────────────────────────────────

var (
	tileHeadPx = struct{ name, caption float64 }{28, 21}
	tileFootPx = struct{ counts, none float64 }{26, 8}
)

const (
	countsCols = 3
	phoneRefW  = 350
)

// TileOf is a tile's frame at a pick (top, h).
func TileOf(narrow bool, cols int) (top, h float64) {
	if !narrow || cols <= 2 {
		return TileTop, TileH
	}
	px := (phoneRefW - 32 - float64(cols-1)*12) / float64(cols) / TileW
	head, foot := tileHeadPx.name/px, tileFootPx.counts/px
	if cols > countsCols {
		head, foot = tileHeadPx.caption/px, tileFootPx.none/px
	}
	return Bench.Top - head, Bench.Bottom - Bench.Top + head + foot
}

// ── the crew ────────────────────────────────────────────────────────────

func DefaultCrewCols(narrow bool) int {
	if narrow {
		return 2
	}
	return 5
}

// Slot is an agent or a gap (nil).
type CrewRow struct {
	Slots []*Agent
	Width int
}

func rowOf(slots []*Agent) CrewRow { return CrewRow{Slots: slots, Width: len(slots)} }

// closedRows is each row with its empty slots taken out, centred on its own length.
func closedRows(rows []CrewRow) []CrewRow {
	out := make([]CrewRow, 0, len(rows))
	for _, r := range rows {
		var slots []*Agent
		for _, a := range r.Slots {
			if a != nil {
				slots = append(slots, a)
			}
		}
		out = append(out, rowOf(slots))
	}
	return out
}

func reach(r CrewRow) float64 {
	return math.Max(float64(r.Width-1)/2, float64(len(r.Slots)-1)-float64(r.Width-1)/2)
}

func CrewRows(agents []Agent, ties []Tie, cols int) []CrewRow {
	chunk := func(list []*Agent) []CrewRow {
		var out []CrewRow
		for i := 0; i < len(list); i += cols {
			out = append(out, rowOf(append([]*Agent(nil), list[i:min(i+cols, len(list))]...)))
		}
		return out
	}
	var leads, rest []*Agent
	for i := range agents {
		if agents[i].Orch {
			leads = append(leads, &agents[i])
		} else {
			rest = append(rest, &agents[i])
		}
	}
	shaped := func(order []*Agent) []CrewRow {
		rows := append(chunk(leads), chunk(order)...)
		if len(rows) == 0 {
			return []CrewRow{rowOf(nil)}
		}
		return rows
	}
	known := map[string]bool{}
	for _, a := range agents {
		known[a.ID] = true
	}
	near := map[string][]string{}
	for _, t := range ties {
		if t.A == t.B || !known[t.A] || !known[t.B] {
			continue
		}
		near[t.A] = append(near[t.A], t.B)
		near[t.B] = append(near[t.B], t.A)
	}
	anyTied := false
	for _, l := range leads {
		if len(near[l.ID]) > 0 {
			anyTied = true
		}
	}
	if !anyTied {
		return shaped(rest)
	}

	placed := map[string]bool{}
	for _, l := range leads {
		placed[l.ID] = true
	}
	tree := chunk(leads)
	var bfs []*Agent
	level := append([]CrewRow(nil), tree...)
	for {
		order := map[string]int{}
		slotOf := map[string]int{}
		for _, row := range level {
			for c, a := range row.Slots {
				if a != nil {
					order[a.ID] = len(order)
					slotOf[a.ID] = c
				}
			}
		}
		parentOf := func(a *Agent) (string, bool) {
			var ps []string
			for _, p := range near[a.ID] {
				if _, ok := order[p]; ok {
					ps = append(ps, p)
				}
			}
			if len(ps) == 0 {
				return "", false
			}
			sort.SliceStable(ps, func(i, j int) bool { return order[ps[i]] < order[ps[j]] })
			return ps[0], true
		}
		type kid struct {
			a *Agent
			p string
			i int
		}
		var kids []kid
		for _, a := range rest {
			if placed[a.ID] {
				continue
			}
			if p, ok := parentOf(a); ok {
				kids = append(kids, kid{a, p, len(kids)})
			}
		}
		sort.SliceStable(kids, func(i, j int) bool {
			if order[kids[i].p] != order[kids[j].p] {
				return order[kids[i].p] < order[kids[j].p]
			}
			return kids[i].i < kids[j].i
		})
		if len(kids) == 0 {
			break
		}
		for _, k := range kids {
			placed[k.a.ID] = true
			bfs = append(bfs, k.a)
		}
		var next []CrewRow
		if len(level) == 1 && level[0].Width > 1 && len(kids) <= level[0].Width {
			above := level[0]
			slots := make([]*Agent, above.Width)
			for _, k := range kids {
				want := slotOf[k.p]
				var free []int
				for c := range slots {
					if slots[c] == nil {
						free = append(free, c)
					}
				}
				sort.SliceStable(free, func(i, j int) bool {
					di, dj := absI(free[i]-want), absI(free[j]-want)
					if di != dj {
						return di < dj
					}
					return free[j] < free[i]
				})
				slots[free[0]] = k.a
			}
			next = []CrewRow{{Slots: slots, Width: above.Width}}
		} else {
			list := make([]*Agent, len(kids))
			for i, k := range kids {
				list[i] = k.a
			}
			next = chunk(list)
		}
		tree = append(tree, next...)
		level = next
	}
	var loose []*Agent
	for _, a := range rest {
		if !placed[a.ID] {
			loose = append(loose, a)
		}
	}
	// No empty slot (owner 2026-12-07): every row closes up and centres, so
	// removing an agent re-flows the crew instead of leaving a gap.
	tree = closedRows(tree)
	if n := len(tree); n > 1 {
		last := tree[n-1].Slots
		take := min(len(loose), max(0, cols-len(last)))
		tree[n-1] = rowOf(append(append([]*Agent(nil), last...), loose[:take]...))
		loose = loose[take:]
	}
	tree = append(tree, chunk(loose)...)

	plain := shaped(rest)
	maxReach := func(rows []CrewRow) float64 {
		m := math.Inf(-1)
		for _, r := range rows {
			m = math.Max(m, reach(r))
		}
		return m
	}
	if len(tree) <= len(plain) && maxReach(tree) <= maxReach(plain) {
		return tree
	}
	var unplaced []*Agent
	for _, a := range rest {
		if !placed[a.ID] {
			unplaced = append(unplaced, a)
		}
	}
	return shaped(append(bfs, unplaced...))
}

type Crew struct {
	At   map[string]Pos
	Next Pos
	Box  Box
}

func CrewOf(agents []Agent, narrow bool, cols int, ties []Tie) Crew {
	if cols <= 0 {
		cols = DefaultCrewCols(narrow)
	}
	rows := CrewRows(agents, ties, cols)
	at := map[string]Pos{}
	top := -float64(len(rows)-1)*ROW/2 - 10
	for r, row := range rows {
		for c, a := range row.Slots {
			if a != nil {
				at[a.ID] = Pos{(float64(c) - float64(row.Width-1)/2) * COL, top + float64(r)*ROW}
			}
		}
	}
	last := len(rows) - 1
	lastRow := rows[last]
	lastLen := float64(len(lastRow.Slots))
	lastMid := float64(lastRow.Width-1) / 2
	var next Pos
	switch {
	case int(lastLen) < cols:
		next = Pos{(lastLen - lastMid - 0.5) * COL, top + float64(last)*ROW}
	case narrow:
		next = Pos{-float64(cols-1) / 2 * COL, top + float64(last+1)*ROW}
	default:
		next = Pos{(lastLen - 1 - lastMid + 1) * COL, top + float64(last)*ROW}
	}
	wide := 1.0
	for _, r := range rows {
		wide = math.Max(wide, 2*reach(r)+1)
	}
	if int(lastLen) < cols {
		wide++
	}
	return Crew{At: at, Next: next, Box: Box{W: math.Max(560, wide*COL+360), H: math.Max(420, float64(len(rows))*ROW+300), CY: 40}}
}

// ── the artifacts ───────────────────────────────────────────────────────

type Shelf struct {
	Order         []string
	Left, Span, Y float64
}

type Thumbs struct {
	Order  []string
	At     map[string]Pos
	RowH   float64
	Shelf  Shelf
	ShelfY float64
	Box    Box
}

const (
	thumbW    = 168
	shelfDrop = 30
)

func ThumbsOf(items []Item, agents []Agent, narrow bool) Thumbs {
	sorted := append([]Item(nil), items...)
	sort.SliceStable(sorted, func(i, j int) bool { return len(sorted[i].Owners) > len(sorted[j].Owners) })
	order := make([]string, len(sorted))
	for i, it := range sorted {
		order[i] = it.ID
	}
	cols, dx, rowH := 3, 230.0, 190.0
	if narrow {
		cols, dx, rowH = 2, 200, 196
	}
	rows := max(1, (len(order)+cols-1)/cols)
	at := map[string]Pos{}
	for g, id := range order {
		row := g / cols
		inRow := min(cols, len(order)-row*cols)
		at[id] = Pos{(float64(g%cols) - float64(inRow-1)/2) * dx, float64(row) * rowH}
	}
	shelfY := -170.0
	carrying := map[string]bool{}
	for _, it := range items {
		for _, o := range it.Owners {
			carrying[o] = true
		}
	}
	var shelf []string
	for _, a := range agents {
		if carrying[a.ID] {
			shelf = append(shelf, a.ID)
		}
	}
	for _, a := range agents {
		if !carrying[a.ID] {
			shelf = append(shelf, a.ID)
		}
	}
	span := float64(cols-1)*dx + thumbW
	gridH := float64(rows-1) * rowH
	w := 820.0
	if narrow {
		w = 400
	}
	return Thumbs{
		Order: order, At: at, RowH: rowH,
		Shelf:  Shelf{Order: shelf, Left: -span / 2, Span: span, Y: shelfY + shelfDrop},
		ShelfY: shelfY,
		Box:    Box{W: w, H: gridH + 520, CY: (shelfY - 80 + gridH + 160) / 2},
	}
}

type ShelfRow struct {
	X, O     map[string]float64
	Seal     float64
	Per, Max int
}

func ShelfRowOf(s Shelf, scroll, k float64) ShelfRow {
	n := len(s.Order)
	per := max(1, min(n, GroupFits(s.Span/k)))
	mx := max(0, n-per)
	at := math.Min(float64(mx), math.Max(0, scroll))
	r := ShelfRow{X: map[string]float64{}, O: map[string]float64{}, Per: per, Max: mx}
	for i, id := range s.Order {
		d := float64(i) - at
		r.X[id] = s.Left + k*(GroupFace/2+d*GroupStep)
		r.O[id] = GroupFade(d, float64(per))
	}
	r.Seal = s.Left + k*(GroupFace+float64(min(n, per)-1)*GroupStep+GroupSealGap)
	return r
}

// ── the device: a machine's workspaces as tiles ─────────────────────────

const DefaultScreenAspect = 16.0 / 10

func ScreenAspectOf(w, h float64) float64 {
	if !(w > 0) || !(h > 0) {
		return DefaultScreenAspect
	}
	return math.Min(4, math.Max(0.4, w/h))
}

func ScreenOf(b Box, aspect float64) Box {
	if b.W/b.H < aspect {
		return Box{W: b.H * aspect, H: b.H, CY: b.CY}
	}
	return Box{W: b.W, H: b.W / aspect, CY: b.CY}
}

func DefaultDeviceCols(narrow bool) int {
	if narrow {
		return 1
	}
	return 2
}

const (
	TileDrawnW      = 260
	DefaultTileSize = 1.0
	gridMaxCols     = 8
	fillMax         = 2
	titleGap        = 14
)

func TileFaceS(size float64) float64 { return size * TileDrawnW / (SWS * TileW) }

func form(narrow bool, wide, nar float64) float64 {
	if narrow {
		return nar
	}
	return wide
}

func GridColsFor(w float64, narrow bool, size float64) int {
	best := 1
	for c := 2; c <= gridMaxCols; c++ {
		boxW := float64(c)*SWS*TileW + float64(c-1)*form(narrow, 32, 24) + form(narrow, 60, 0)
		if (w-32)/boxW*SWS*TileW/TileDrawnW < size {
			break
		}
		best = c
	}
	return best
}

func ScreenGridCols(w, h float64, narrow bool, size float64) int {
	if narrow && h > w {
		return 2
	}
	return GridColsFor(w, narrow, size)
}

type Device struct {
	At                                          map[string]Pos
	Box, Screen                                 Box
	TitleBottom, DX, GridTop, GridH, RowH, Left float64
	TileTop, TileH                              float64
	Face                                        float64
	Fill                                        bool
	Cols                                        int
}

// DeviceOf lays a machine's workspaces out as tiles. picked and fitCols are
// 0 when not given.
func DeviceOf(ids []string, narrow bool, aspect float64, picked int, size float64, fitCols int) Device {
	if aspect == 0 {
		aspect = DefaultScreenAspect
	}
	if size == 0 {
		size = DefaultTileSize
	}
	fits := 0
	if picked == 0 && fitCols != 0 {
		fits = fitCols
	}
	pick := picked
	if pick == 0 {
		pick = fits
	}
	if pick == 0 {
		pick = DefaultDeviceCols(narrow)
	}
	cols := max(1, min(pick, len(ids)))
	ttop, th0 := TileOf(narrow, cols)
	tw := SWS * TileW
	th := SWS * th0
	gap := form(narrow, 32, 24)
	dx, dy := tw+gap, th+gap
	rows := max(1, (len(ids)+cols-1)/cols)
	gridW := float64(cols)*dx - gap
	gridH := float64(rows)*dy - gap
	left := -gridW / 2
	gridTop := -gridH / 2
	at := map[string]Pos{}
	for g, id := range ids {
		at[id] = Pos{left + float64(g%cols)*dx - SWS*TileLeft, gridTop + float64(g/cols)*dy - SWS*ttop}
	}
	titleBottom := gridTop - titleGap
	top := titleBottom - form(narrow, 64, 46)
	bottom := -gridTop + form(narrow, 12, 0)
	box := Box{W: gridW + form(narrow, 60, 0), H: bottom - top, CY: (top + bottom) / 2}
	fill := fits != 0 && len(ids) >= fits
	face := TileFaceS(size)
	if fill {
		face = TileFaceS(size * fillMax)
	}
	return Device{At: at, Box: box, Screen: ScreenOf(box, aspect), TitleBottom: titleBottom, DX: dx, GridTop: gridTop, GridH: gridH, RowH: dy, Left: left, TileTop: ttop, TileH: th0, Face: face, Fill: fill, Cols: cols}
}

func ScreenCols(count int, aspect float64) int {
	ids := make([]string, max(1, count))
	for i := range ids {
		ids[i] = "s"
	}
	best, width := 1, math.Inf(1)
	for c := 1; c <= len(ids); c++ {
		w := DeviceOf(ids, false, aspect, c, 0, 0).Screen.W
		if w < width-1e-6 {
			width, best = w, c
		}
	}
	return best
}

// ── the devices: every machine in a row of frames ───────────────────────

const (
	MachinesPerRow = 4
	ScreenScale    = 0.5
	Bezel          = 28
	MachineGap     = 180
)

func MachineFrameOf(screen Box, narrow bool) (w, h float64) {
	sw := form(narrow, 600, 900)
	return sw + Bezel, sw*screen.H/screen.W + Bezel
}

func ScreenFit(screen Box, fw, fh float64) float64 {
	return math.Min(ScreenScale, math.Min((fw-Bezel)/screen.W, (fh-Bezel)/screen.H))
}

type Machines struct {
	At        []Pos
	Rows, Per int
	Box       Box
	CX        float64
}

func MachinesAt(count int, fw, fh float64, narrow bool) Machines {
	total := count + 1
	per := min(total, MachinesPerRow)
	if narrow {
		per = 1
	}
	rows := (total + per - 1) / per
	cols := min(total, per)
	room := form(narrow, 170, 280)
	colStep := fw + MachineGap
	rowStep := fh + room + 40
	var at []Pos
	for i := 1; i < total; i++ {
		at = append(at, Pos{float64(i%per) * colStep, float64(i/per) * rowStep})
	}
	left := -fw/2 - 80
	right := float64(cols-1)*colStep + fw/2 + 80
	top := -fh/2 - 40
	bottom := float64(rows-1)*rowStep + fh/2 + room
	return Machines{At: at, Rows: rows, Per: per, Box: Box{W: right - left, H: bottom - top, CY: (top + bottom) / 2}, CX: (left + right) / 2}
}

func FitScale(b Box, vw, vh float64) float64 {
	return math.Min(1, math.Min((vw-32)/b.W, (vh-32)/b.H))
}

func absI(x int) int {
	if x < 0 {
		return -x
	}
	return x
}
