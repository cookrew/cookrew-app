package app

import (
	"encoding/json"
	"math"
	"sort"
	"strings"
	"sync"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

// WHICH AGENTS RIDE ON TOP OF EVERY PAGE, AND WHERE (pets/pet-pick.ts): the
// troop's order and geometry, pure. Checked against the renderer:
// pet_oracle_test.go (parity/oracle/pets.mjs).

const (
	petMaxDesk     = 8
	petMin         = 3
	petDoneFreshMS = 30 * 60_000
	petMaxPhone    = 6
)

// petRow is what choosing a pet reads of an agent (agent-rows.ts · AgentRow).
type petRow struct {
	ID, Name, Preset string
	Orch, Active     bool
	Phase            string // the board's: waiting, working, done, quiet, …
	Unread           bool
	LastActivityAt   float64
	// NewestTool is its turn's newest tool line, "" when none (AgentPets · petUse).
	NewestTool string
}

// pet is one face: its agent and its mood (needs, working, done, asleep).
type pet struct {
	Row  petRow
	Mood string
}

var petRank = map[string]int{"needs": 0, "working": 1, "done": 2, "asleep": 3}

var (
	collateMu sync.Mutex
	// byBase is localeCompare(…, { numeric: true, sensitivity: 'base' }); byFull is localeCompare's default.
	byBase = collate.New(language.Und, collate.Numeric, collate.Loose)
	byFull = collate.New(language.Und)
)

// localeCompareBase is a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }).
func localeCompareBase(a, b string) int {
	collateMu.Lock()
	defer collateMu.Unlock()
	return byBase.CompareString(a, b)
}

// localeCompare is a.localeCompare(b).
func localeCompare(a, b string) int {
	collateMu.Lock()
	defer collateMu.Unlock()
	return byFull.CompareString(a, b)
}

// petByName is by name as a person reads it ("agent 2" before "agent 10"), then by id.
func petByName(a, b petRow) int {
	if c := localeCompareBase(a.Name, b.Name); c != 0 {
		return c
	}
	return localeCompare(a.ID, b.ID)
}

// petMoodOf is what a pet is up to, "" when it does not ride along on its own.
func petMoodOf(row petRow, now float64) string {
	switch {
	case !row.Active:
		return ""
	case row.Phase == "waiting":
		return "needs"
	case row.Phase == "working":
		return "working"
	case row.Phase == "done" && now-row.LastActivityAt < petDoneFreshMS:
		return "done"
	}
	return ""
}

// pickPets is pet-pick.ts · pickPets: needs, working, done (each in its
// order), then the most recently active asleep until there are petMin.
func pickPets(rows []petRow, now float64, most int) (shown, more []pet) {
	var awake []pet
	inAwake := map[string]bool{}
	for _, r := range rows {
		if m := petMoodOf(r, now); m != "" {
			awake = append(awake, pet{r, m})
			inAwake[r.ID] = true
		}
	}
	sort.SliceStable(awake, func(i, j int) bool {
		a, b := awake[i], awake[j]
		if d := petRank[a.Mood] - petRank[b.Mood]; d != 0 {
			return d < 0
		}
		if a.Mood == "working" {
			return petByName(a.Row, b.Row) < 0
		}
		return b.Row.LastActivityAt-a.Row.LastActivityAt < 0
	})
	var asleep []pet
	for _, r := range rows {
		if !inAwake[r.ID] {
			asleep = append(asleep, pet{r, "asleep"})
		}
	}
	sort.SliceStable(asleep, func(i, j int) bool { return asleep[j].Row.LastActivityAt-asleep[i].Row.LastActivityAt < 0 })
	fill := max(0, min(petMin, most)-len(awake))
	all := append(awake, asleep...)
	n := min(max(min(most, len(awake)+fill), 0), len(all))
	return all[:n], all[n:]
}

// petMax is how many pets a troop shows on a screen this wide.
func petMax(width float64) int {
	if width <= 700 {
		return petMaxPhone
	}
	return petMaxDesk
}

// pickItems is pet-pick.ts · pickItems: those of the agents that matter now
// first (focus, most first), then in the order they came (newest first).
func pickItems(ids []string, owners map[string][]string, focus []string, most int) (shown, more []string) {
	// new Map(focus.map(...)): a later duplicate wins.
	rank := map[string]int{}
	for i, id := range focus {
		rank[id] = i
	}
	type entry struct {
		id    string
		index int
		score float64
	}
	es := make([]entry, len(ids))
	for i, id := range ids {
		score := math.Inf(1)
		for _, o := range owners[id] {
			if r, ok := rank[o]; ok && float64(r) < score {
				score = float64(r)
			}
		}
		es[i] = entry{id, i, score}
	}
	sort.SliceStable(es, func(i, j int) bool {
		if es[i].score != es[j].score {
			return es[i].score < es[j].score
		}
		return es[i].index < es[j].index
	})
	for i, e := range es {
		if i < most {
			shown = append(shown, e.id)
		} else {
			more = append(more, e.id)
		}
	}
	return shown, more
}

// petURL is `new URL(raw)` for the pets' reads, credentials and all (the
// address bar's parser refuses them; a page's URL may carry them).
func petURL(raw string) (webURL, bool) {
	trimmed := strings.TrimFunc(raw, isC0Space)
	if i := strings.Index(trimmed, "://"); i > 0 {
		start := i + 3
		end := strings.IndexAny(trimmed[start:], "/\\?#")
		if end < 0 {
			end = len(trimmed) - start
		}
		if at := strings.LastIndexByte(trimmed[start:start+end], '@'); at >= 0 {
			trimmed = trimmed[:start] + trimmed[start+at+1:]
		}
	}
	return parseWebURL(trimmed)
}

// faviconOf is a browser's face when the Mac has no picture of its page: its site's icon, "" for none.
func faviconOf(raw string) string {
	u, ok := petURL(raw)
	if !ok || u.scheme != "https" && u.scheme != "http" {
		return ""
	}
	h := u.hostname
	if !strings.Contains(h, ".") || h == "localhost" || strings.HasPrefix(h, "127.") {
		return ""
	}
	return "https://" + u.host() + "/favicon.ico"
}

// petClick is what a click on a face does: the first opens its card, the second (card open) opens it in full.
func petClick(openID, id string) string {
	if openID == id {
		return "full"
	}
	return "card"
}

// petSpot is where a troop sits: x in from its own side, bottom up from the bottom.
type petSpot struct {
	X      float64 `json:"x"`
	Bottom float64 `json:"bottom"`
}

func petHome(stageBottomGap, width float64) petSpot {
	x := 4.0
	if width <= 700 {
		x = 2
	}
	return petSpot{X: x, Bottom: math.Max(6, jsRound(stageBottomGap)+8)}
}

// clampSpot keeps the troop on screen.
func clampSpot(s petSpot, tw, th, vw, vh float64) petSpot {
	return petSpot{
		X:      jsRound(math.Min(math.Max(s.X, 4), math.Max(4, vw-tw-4))),
		Bottom: jsRound(math.Min(math.Max(s.Bottom, 4), math.Max(4, vh-th-4))),
	}
}

// readSpot is a saved spot, ok false when there is none or it is not one.
func readSpot(raw string) (petSpot, bool) {
	if raw == "" {
		return petSpot{}, false
	}
	var v map[string]any
	if json.Unmarshal([]byte(raw), &v) != nil {
		return petSpot{}, false
	}
	x, ok1 := v["x"].(float64)
	b, ok2 := v["bottom"].(float64)
	if !ok1 || !ok2 {
		return petSpot{}, false
	}
	return petSpot{x, b}, true
}

// petBox is a rect on the screen (left, top, width, height).
type petBox struct{ Left, Top, Width, Height float64 }

// cardPlacement is where a pet's card opens: beside its face toward the
// middle, level with it, inside the band between the header and the bottom bar.
func cardPlacement(face petBox, cw, ch, vw, vh float64, side string, gap float64, bandTop, bandBottom float64) (left, top float64) {
	beside := face.Left + face.Width + gap
	if side == "right" {
		beside = face.Left - gap - cw
	}
	left = math.Min(math.Max(8, beside), math.Max(8, vw-cw-8))
	level := face.Top + face.Height/2 - ch/2
	top = math.Min(math.Max(bandTop+8, level), math.Max(bandTop+8, bandBottom-ch-8))
	return jsRound(left), jsRound(top)
}

// nameTagSpot is where a hovered face's name tag sits: level with the face,
// from its middle toward the middle of the screen. right is set on the right side, left on the left.
func nameTagSpot(face petBox, side string, vw float64) (top, height float64, left, right *float64) {
	middle := face.Left + face.Width/2
	top, height = jsRound(face.Top-2), jsRound(face.Height+4)
	if side == "right" {
		r := jsRound(vw - middle)
		return top, height, nil, &r
	}
	l := jsRound(middle)
	return top, height, &l, nil
}
