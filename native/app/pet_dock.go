package app

import (
	"math"
	"strings"
)

// THE TROOPS ATTACH TO THE FULL VIEW (pets/pet-dock.ts), the card grows out of
// its face (pet-morph.ts) and where the stage ends (stage-floor.ts): the
// geometry, as numbers. Checked against the renderer: pet_oracle_test.go.

const (
	petInsetTop, petInsetSide, petInsetBottom = 78.0, 14.0, 12.0
	petLaneWide, petLaneNarrow                = 56.0, 0.0
	petNarrowPX, petSnapPX                    = 900.0, 90.0
	petPhonePX, petStripPX                    = 700.0, 44.0
	petStripFace, petStripStep                = 28.0, 16.0
	petStripOwn                               = 14 + 6 + 6 + 28.0
	petStripShared                            = 186 + petStripStep
	petRowGapPX                               = 8.0
)

// stripFaces is how many faces a troop's row in the phone's strip holds.
func stripFaces(side string, vw float64) int {
	if side == "right" {
		return int(math.Max(3, math.Floor((vw-petStripShared-petStripOwn-petStripFace)/petStripStep)+1))
	}
	if vw < 380 {
		return 2
	}
	return 3
}

func stripRoom(side string, vw float64) float64 {
	return petStripFace + float64(stripFaces(side, vw)-1)*petStripStep
}

func dockedCount(count int, side string, vw float64) int {
	if vw <= petPhonePX {
		return min(count, stripFaces(side, vw))
	}
	return count
}

// stripPage is one page of the strip's row: the next size faces, how many are behind, and whether it is the last.
func stripPage(total, size, page int) (start, end, rest int, last bool) {
	per := max(1, size)
	pages := max(1, int(math.Ceil(float64(total)/float64(per))))
	start = (((page % pages) + pages) % pages) * per
	end = min(total, start+per)
	return start, end, total - end, end >= total
}

func laneWidth(vw float64) float64 {
	if vw < petNarrowPX {
		return petLaneNarrow
	}
	return petLaneWide
}

// sheetBox is the paper sheet inside the full view, given the lanes the attached troops take.
func sheetBox(full petBox, laneLeft, laneRight float64) petBox {
	left := full.Left + petInsetSide + laneLeft
	right := full.Left + full.Width - petInsetSide - laneRight
	top := full.Top + petInsetTop
	return petBox{left, top, math.Max(0, right-left), math.Max(0, full.Top+full.Height-petInsetBottom-top)}
}

// sheetOf is the sheet as the page draws it: the full view less its ::after's insets.
func sheetOf(full petBox, top, left, right, bottom float64) petBox {
	return petBox{full.Left + left, full.Top + top, math.Max(0, full.Width-left-right), math.Max(0, full.Height-top-bottom)}
}

// columnMiddle is where an attached column's middle stands.
func columnMiddle(side string, full, sheet petBox, troopW float64) (x, y float64) {
	laneLeft, laneRight := full.Left, sheet.Left
	if side == "right" {
		laneLeft, laneRight = sheet.Left+sheet.Width, full.Left+full.Width
	}
	lane := laneRight - laneLeft
	switch {
	case lane >= troopW:
		x = laneLeft + lane/2
	case side == "right":
		x = sheet.Left + sheet.Width - troopW/2 - 4
	default:
		x = sheet.Left + troopW/2 + 4
	}
	return x, sheet.Top + sheet.Height/2
}

// dockedSpot is the attached troop's top left.
func dockedSpot(side string, full, sheet petBox, tw, th, vw, vh float64) (left, top float64) {
	if vw <= petPhonePX {
		return stripSpot(side, sheet, tw, th, vw)
	}
	mx, my := columnMiddle(side, full, sheet, tw)
	left = math.Min(math.Max(0, mx-tw/2), math.Max(0, vw-tw))
	top = math.Min(math.Max(sheet.Top, my-th/2), math.Max(sheet.Top, sheet.Top+sheet.Height-th))
	return jsRound(left), jsRound(math.Max(0, top))
}

func stripSpot(side string, sheet petBox, tw, th, vw float64) (left, top float64) {
	left = sheet.Left
	if side == "right" {
		left = sheet.Left + sheet.Width - tw
	}
	top = sheet.Top - petStripPX + (petStripPX-th)/2
	return jsRound(math.Min(math.Max(0, left), math.Max(0, vw-tw))), jsRound(math.Max(0, top))
}

// rowSpot is a troop in an agent's full view's head row on a phone.
func rowSpot(side string, row petBox, toolsLeft, tw, th, vw float64, shared bool) (left, top float64) {
	wanted := row.Left
	if side == "right" && shared {
		wanted = toolsLeft - petRowGapPX - tw
	}
	left = math.Min(math.Max(row.Left, wanted), math.Max(0, vw-tw))
	return jsRound(left), jsRound(row.Top + (row.Height-th)/2)
}

// nearDock is a dragged troop close enough to its column to snap on.
func nearDock(side string, troop, full, sheet petBox) bool {
	mx, _ := columnMiddle(side, full, sheet, troop.Width)
	cx, cy := troop.Left+troop.Width/2, troop.Top+troop.Height/2
	return math.Abs(cx-mx) <= petSnapPX && cy >= sheet.Top && cy <= sheet.Top+sheet.Height
}

// dockedOrder is who stands in an attached column: never the one the full
// view shows, the ones wired to it first, the rest after them dimmed.
func dockedOrder(ids []string, exclude string, first []string) (order []string, dim map[string]bool) {
	dim = map[string]bool{}
	var kept []string
	for _, id := range ids {
		if id != exclude {
			kept = append(kept, id)
		}
	}
	if len(first) == 0 {
		return kept, dim
	}
	wired := map[string]bool{}
	for _, id := range first {
		wired[id] = true
	}
	var rest []string
	for _, id := range kept {
		if wired[id] {
			order = append(order, id)
		} else {
			rest = append(rest, id)
			dim[id] = true
		}
	}
	return append(order, rest...), dim
}

// ── pet-morph.ts ──

const (
	petMorphMS          = 280
	petMorphContentFrom = 0.55
)

// faceTransform lays the card, at its final box, exactly over the face (a CSS transform).
func faceTransform(face, card petBox) string {
	if card.Width <= 0 || card.Height <= 0 {
		return "none"
	}
	dx := face.Left + face.Width/2 - (card.Left + card.Width/2)
	dy := face.Top + face.Height/2 - (card.Top + card.Height/2)
	sx, sy := face.Width/card.Width, face.Height/card.Height
	return "translate(" + jsNum(petRound(dx, 2)) + "px, " + jsNum(petRound(dy, 2)) + "px) scale(" + jsNum(petRound(sx, 4)) + ", " + jsNum(petRound(sy, 4)) + ")"
}

func petRound(n float64, places int) float64 {
	k := math.Pow(10, float64(places))
	return jsRound(n*k) / k
}

// stageFloor is where the stage ends for what stands on it (stage-floor.ts).
func stageFloor(stageBottom float64, dockTop *float64, viewport float64, trayTop *float64) float64 {
	d, t := stageBottom, stageBottom
	if dockTop != nil {
		d = *dockTop
	}
	if trayTop != nil {
		t = *trayTop
	}
	return math.Min(math.Min(viewport, stageBottom), math.Min(d, t))
}

// ── the item's face (ItemPets.tsx · itemFaceOf, stage-select.ts) ──

// petHostPath is stage-select.ts · hostPath: "https://example.com/a/b?q#f" → "example.com/a/b".
func petHostPath(raw string) string {
	u, ok := petURL(raw)
	if !ok {
		return raw
	}
	if u.path == "/" {
		return u.host()
	}
	return u.host() + u.path
}

// noteFirstLine is stage-select.ts · firstLine: a note's first line worth reading.
func noteFirstLine(text string) string {
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimLeft(raw, "#")
		if len(line) < len(raw) {
			line = strings.TrimLeftFunc(line, petIsSpace)
		}
		line = strings.Map(func(r rune) rune {
			if strings.ContainsRune("*_`>", r) {
				return -1
			}
			return r
		}, line)
		if line = jsTrim(line); line != "" {
			return line
		}
	}
	return ""
}

// petIsSpace is \s, as a rune test.
func petIsSpace(r rune) bool { return jsTrim(string(r)) == "" }
