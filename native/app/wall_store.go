package app

import (
	"fmt"
	"math"
	"slices"
)

// The screen wall's numbers: renderer/src/workspace-wall-store.ts, every
// offset, depth, angle and shade the wall draws, and no pixels. Equal to the
// TS on random walls (shell_oracle_test.go).

// WallTier is how far apart the screens sit at one width band.
type WallTier struct {
	StepA, StepB, Depth, DepthB float64
	ScreenW, ScreenH            float64
	Perspective                 float64
}

func tierFor(width float64, height *float64) WallTier {
	if height != nil && *height > width && width < 520 {
		sw := jsRound(width * 0.62)
		return WallTier{StepA: jsRound(width * 0.42), StepB: jsRound(width * 0.18), Depth: 90, DepthB: 60, ScreenW: sw, ScreenH: jsRound(sw * 0.62), Perspective: 900}
	}
	if width < 520 {
		return WallTier{136, 66, 86, 62, 196, 124, 900}
	}
	if width < 760 {
		return WallTier{212, 106, 120, 88, 300, 188, 1500}
	}
	return WallTier{300, 150, 150, 110, 430, 270, 1500}
}

// newWorkspaceID is the empty screen at the end of the row, where a workspace is made.
const newWorkspaceID = "__new__"

const (
	wallVisibleDepth = 3
	wallMirrorDepth  = 1
	shadePerStep     = 0.12
	shadeMax         = 0.42
	tiltDeg          = 34
)

// wallFace is a workspace as the wall knows it.
type wallFace struct{ ID, Name, Icon, Dir string }

func withNewScreen(ws []wallFace) []wallFace {
	return append(slices.Clone(ws), wallFace{ID: newWorkspaceID, Name: "New workspace", Icon: "+"})
}

// mruOrder: the recent ones newest first, then the rest in the store's order.
func mruOrder(ws []wallFace, recent []string) []wallFace {
	// A Map by id, as the TS builds it: a repeated id keeps its last face.
	byID := make(map[string]int, len(ws))
	for i, w := range ws {
		byID[w.ID] = i
	}
	var out []wallFace
	for _, id := range recent {
		if i, ok := byID[id]; ok {
			out = append(out, ws[i])
			delete(byID, id)
		}
	}
	for _, w := range ws {
		if _, ok := byID[w.ID]; ok {
			out = append(out, w)
		}
	}
	return out
}

// openingPick opens on the previous workspace, the Alt+Tab semantic.
func openingPick(count int) int {
	if count > 1 {
		return 1
	}
	return 0
}

// stepPick moves the pick, wrapping.
func stepPick(pick, count, by int) int {
	if count <= 0 {
		return 0
	}
	return (((pick + by) % count) + count) % count
}

// shotAge is how old a picture is, short enough for a corner stamp ("" with none).
func shotAge(at *float64, now float64) string {
	if at == nil {
		return ""
	}
	ms := math.Max(0, now-*at)
	const minute, hour, day = 60_000, 3_600_000, 86_400_000
	switch {
	case ms < minute:
		return "just now"
	case ms < hour:
		return jsNumber(math.Floor(ms/minute)) + "m ago"
	case ms < day:
		return jsNumber(math.Floor(ms/hour)) + "h ago"
	}
	return jsNumber(math.Floor(ms/day)) + "d ago"
}

// wallScreen is one screen where it sits.
type wallScreen struct {
	wallFace
	New                 bool
	Age                 string
	Distance            int
	X, Z, Rotate, Scale float64
	// From, and how far the move from it has come (0–1): the screen's place a
	// pick ago, eased to this one (workspace-wall.css · .cr-wsw-screen).
	From           [4]float64
	Ease           float64
	ZIndex         int
	Opacity        float64
	Shade          float64
	Mirror, Picked bool
	Live           bool
}

// transformCSS is the screen's transform as the renderer writes it.
func (s wallScreen) transformCSS() string {
	return fmt.Sprintf("translateX(%spx) translateZ(%spx) rotateY(%sdeg) scale(%s)", jsNumber(s.X), jsNumber(s.Z), jsNumber(s.Rotate), jsNumber(s.Scale))
}

type wallViewModel struct {
	Tier    WallTier
	Screens []wallScreen
	Picked  int // -1 on an empty wall
}

// wallView is where every screen sits. faces includes the new screen (withNewScreen).
func wallView(faces []wallFace, recent []string, activeID string, pick int, width float64, height *float64, shots map[string]*float64, now float64) wallViewModel {
	tier := tierFor(width, height)
	ordered := mruOrder(faces, recent)
	slices.SortStableFunc(ordered, func(a, b wallFace) int {
		return b2i(a.ID == newWorkspaceID) - b2i(b.ID == newWorkspaceID)
	})
	if len(ordered) > 0 {
		pick = stepPick(pick, len(ordered), 0)
	} else {
		pick = 0
	}
	v := wallViewModel{Tier: tier, Picked: -1}
	for index, face := range ordered {
		delta := index - pick
		distance := delta
		if distance < 0 {
			distance = -distance
		}
		sign := 0
		if delta > 0 {
			sign = 1
		} else if delta < 0 {
			sign = -1
		}
		sc := wallScreen{wallFace: face, Distance: distance, Scale: 1, ZIndex: 50 - distance, Opacity: 1}
		if distance != 0 {
			sc.X = tier.StepA*float64(sign) + tier.StepB*float64(delta-sign)
			sc.Z = -tier.Depth - float64(distance-1)*tier.DepthB
			sc.Rotate = -tiltDeg
			if delta < 0 {
				sc.Rotate = tiltDeg
			}
			sc.Scale = 0.94
		}
		sc.New = face.ID == newWorkspaceID
		if !sc.New {
			sc.Age = shotAge(shots[face.ID], now)
		}
		if distance > wallVisibleDepth {
			sc.Opacity = 0
		}
		sc.Shade = math.Min(float64(distance)*shadePerStep, shadeMax)
		sc.Mirror = distance == wallMirrorDepth
		sc.Picked = distance == 0
		sc.Live = face.ID == activeID
		v.Screens = append(v.Screens, sc)
	}
	if pick < len(v.Screens) {
		v.Picked = pick
	}
	return v
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

// flipOnto is the handoff's one transform: the picked screen onto the stage (dx, dy, scale).
func flipOnto(fromL, fromT, fromW, fromH, toL, toT, toW, toH float64) (dx, dy, scale float64) {
	scale = math.Max(toW/math.Max(fromW, 1), toH/math.Max(fromH, 1))
	dx = toL + toW/2 - (fromL + fromW/2)
	dy = toT + toH/2 - (fromT + fromH/2)
	return
}
