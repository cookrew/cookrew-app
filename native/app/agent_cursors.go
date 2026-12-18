package app

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"
	"net/url"
	"regexp"
)

// THE AGENTS' CURSORS OVER A BROWSER CARD (use-cursors.ts + use/UseOverlay.tsx,
// reworked for several agents on one page, owner 2026-12-05). Every
// `cookrew browser click/fill/type` an agent runs arrives as a use signal
// (shared/use-signal.ts): the desktop's owner link carries it as use:signal,
// the console's stream as "use". Each agent gets one cursor per card, in its
// hue, with a chip saying who it is and what it did; when the daemon knows
// the element it acted on, the element is outlined.
//
// Where this deliberately differs from use-cursors.ts: the renderer sent a
// cursor home (to its pet's corner) 2.6 s after its last action. With a crew
// on one page that left nothing to show who holds what, so here a cursor
// PARKS on its last element instead: dimmed after cursorDimAfter, its outline
// kept faint (the line that agent holds stays marked). Everything else keeps
// parity: the hue (hueOf), the arrow and badge, a ripple on a press.
//
// A cursor follows its agent's RUN STATE (owner, 12-07): shown while the
// agent runs (thinking, working, waiting on a tool or the owner), whatever
// time has passed since it acted; when the agent comes to rest (replied,
// idle, offline, exited) its outline goes at once and the cursor fades out
// over cursorFade, leaving nothing held on the page. It rests, undrawn, where
// it was, and shows parked there again as soon as its agent runs again (one
// status push). Cursors live only in memory: no restart brings one back. An
// agent whose turn this app has never heard of keeps the old clock (it
// leaves after cursorLeaveAfter).

const (
	cursorMove       = 200 * time.Millisecond
	cursorRipple     = 650 * time.Millisecond
	cursorDimAfter   = 4 * time.Second
	cursorLeaveAfter = 60 * time.Second
	// cursorFade is how long a cursor takes to fade once its agent rests.
	cursorFade = 400 * time.Millisecond
	// cursorLagGrace: an action that arrives while its agent is still known
	// at rest (the turn's push not here yet) shows this long before it fades.
	cursorLagGrace = 1500 * time.Millisecond
	cursorsPerCard = 8
	cursorLabelMax = 28
	chipH          = 16
	chipGap        = 2
)

// holdVerb is the TODO board's word that an agent holds a row (use-signal.ts ·
// HOLD_VERB; the daemon's board-holds.ts), with no point that it holds none.
const holdVerb = "hold"

// holdStale: a hold the daemon has not said again for this long is not believed
// (it says every hold again every 10 s).
const holdStale = 30 * time.Second

// boardHold is a row an agent holds on a board card: where its Who cell is,
// the row's box, as fractions of the page's viewport, and the row's name.
type boardHold struct {
	X, Y  float64
	Box   fracBox
	Label string
	Line  string // the row's own id (data-line), by which a web view finds it
	At    time.Time
}

// useSignalIn is a use signal as the daemon sends it (shared/use-signal.ts).
type useSignalIn struct {
	Agent    string                  `json:"agent"`
	Card     string                  `json:"card"`
	Use      string                  `json:"use"`
	Verb     string                  `json:"verb"`
	At       int64                   `json:"at"`
	Point    *struct{ X, Y float64 } `json:"point"`
	Viewport *struct {
		Width  float64 `json:"width"`
		Height float64 `json:"height"`
	} `json:"viewport"`
	Box *struct {
		X      float64 `json:"x"`
		Y      float64 `json:"y"`
		Width  float64 `json:"width"`
		Height float64 `json:"height"`
	} `json:"box"`
	Label *string `json:"label"`
	// Own: the page named what the action holds ([data-use-target]); Box and
	// Label are that thing (a TODO's row), not the input the agent filled.
	Own bool `json:"own"`
	// Line: on a hold, the board's id of the row (data-line).
	Line *string `json:"line"`
}

// fracBox is a box as fractions of the page's viewport.
type fracBox struct{ X, Y, W, H float64 }

// agentCursor is one agent's cursor on one card. Positions are fractions of
// the page's viewport (may lie outside 0..1: an element below the fold).
type agentCursor struct {
	Agent   string
	Verb    string
	Label   string
	X, Y    float64
	FromX   float64
	FromY   float64
	Box     *fracBox
	MovedAt time.Time
	ActedAt time.Time
	Pressed bool // the last action pointed somewhere (a ripple)
	// Held: the last placed action landed on something the page names as held
	// (a TODO's row): the chip says that row, not the verb.
	Held bool
	// Target is the page's own name for what it holds (its data-use-label, as
	// the signal said it, uncut), by which the web view finds that row.
	Target string
	// Line is the board's id of the row a hold parks on (data-line); set only
	// at draw time, on a cursor parked on a hold (parkedOn).
	Line string
	// The agent's run state, set at draw time (withRunState), never stored:
	// Known, this app has heard its turn; Running, it is thinking, working or
	// waiting; RestAt, when it last came to rest (zero while it runs).
	Known   bool
	Running bool
	RestAt  time.Time
	// Hue is this cursor's colour on this card, fixed when it arrives: hueOf's
	// when no other cursor here is near it, else the next free slot of
	// hueWheel (distinctHue), so two agents on one page never share a colour.
	Hue int
}

// hueWheel is the wheel a cursor falls back on, 15° apart.
var hueWheel = func() []int {
	w := make([]int, 0, 24)
	for h := 0; h < 360; h += 15 {
		w = append(w, h)
	}
	return w
}()

// hueGap is how far apart two cursors' hues on one card should be for a
// person to tell them apart: 30° is not enough among the greens (owner's
// shot, 12-05: Reviewer and Planner read as one colour), so 60°.
const hueGap = 60

func hueDistance(a, b int) int {
	d := (a - b) % 360
	if d < 0 {
		d += 360
	}
	if d > 180 {
		d = 360 - d
	}
	return d
}

// isBoardArtifact says whether a card is the crew's TODO board (the page's
// Who column colours by hueOf): the daemon names it "TODO" (todo-board.ts ·
// BOARD_CARD_NAME), or it serves note.cookrew.dev.
func isBoardArtifact(name, raw string) bool {
	if name == "TODO" {
		return true
	}
	u, err := url.Parse(raw)
	return err == nil && u.Host == "note.cookrew.dev"
}

// pageDrawsCursors is whether a page draws its agents' cursors itself: the
// machine's own TODO sheet (note-site/page.html, a loopback /d/<doc>, which
// declares <meta name="cookrew-cursors" content="page">) shows every agent of
// its workspace as a shared doc shows its people (owner 12-08). Cookrew draws
// none of its own over it, so nothing is shown twice.
func pageDrawsCursors(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" {
		return false
	}
	switch u.Hostname() {
	case "127.0.0.1", "localhost", "::1":
	default:
		return false
	}
	return noteSheetPath.MatchString(u.Path)
}

var noteSheetPath = regexp.MustCompile(`^/d/[a-z0-9][a-z0-9-]{0,63}/?$`)

// cursorsOwnedByPage is pageDrawsCursors for a card, by the page it shows now.
func (s *Store) cursorsOwnedByPage(card string) bool {
	if c := s.itemCard(card); c != nil && c.Kind == "browser" {
		return pageDrawsCursors(activeBrowserTab(*c).URL)
	}
	return false
}

// plainHue is whether this card's cursors wear exactly their agent's hueOf,
// so the page's Who column and the cursor agree there. Other cards keep the
// distinct-hue rule (two agents on one page never share a colour).
func (s *Store) plainHue(card string) bool {
	n := s.cardNode(card)
	return n != nil && isBoardArtifact(n.Name, n.URL)
}

// distinctHue is a new cursor's hue among those already on the card
// (pickHue over its hueOf). Deterministic, by order of arrival.
func distinctHue(agent string, taken []int) int { return pickHue(hueOf(agent), taken) }

// pickHue keeps own when every hue taken is at least hueGap away; else it takes
// the wheel slot farthest from all of them (nearest own on a tie), so a ninth
// cursor still lands as far from the rest as the wheel allows.
func pickHue(own int, taken []int) int {
	nearest := func(h int) int {
		d := 180
		for _, t := range taken {
			d = min(d, hueDistance(h, t))
		}
		return d
	}
	if nearest(own) >= hueGap {
		return own
	}
	best, bestGap, bestOwn := own, nearest(own), 181
	for _, h := range hueWheel {
		g, o := nearest(h), hueDistance(h, own)
		if g > bestGap || (g == bestGap && o < bestOwn) {
			best, bestGap, bestOwn = h, g, o
		}
	}
	return best
}

// pointedVerb is UseOverlay.tsx's `pointed`: the actions that land on a point.
func pointedVerb(verb string) bool {
	switch verb {
	case "tap", "click", "swipe", "fill", "menu", "action":
		return true
	}
	return false
}

// parseUseSignal reads one signal; ok is false for anything that is not a
// browser card's or a computer card's. A computer card's frame is cast like a
// page's (cast.go · openCast), and its signal's point is in the frame's own
// points: the owner sees where on their screen an agent pressed, as the
// console's UseOverlay.tsx has always shown it. A phone stays out (its frame
// is drawn inside a device bezel).
func parseUseSignal(raw json.RawMessage) (useSignalIn, bool) {
	var sig useSignalIn
	if json.Unmarshal(raw, &sig) != nil || sig.Agent == "" || sig.Card == "" || sig.Verb == "" {
		return sig, false
	}
	return sig, sig.Use == "" || sig.Use == "browser" || sig.Use == "computer"
}

// withSignal is the card's cursors after one signal: the agent's cursor moves
// to where it acted (eased from where it is drawn now), or, for an action with
// no place, stays and pulses. A first action with no place makes no cursor.
// At most cursorsPerCard: the one idle longest gives way.
func withSignal(list []agentCursor, sig useSignalIn, now time.Time) []agentCursor {
	at := -1
	for i, cur := range list {
		if cur.Agent == sig.Agent {
			at = i
		}
	}
	var next agentCursor
	if at >= 0 {
		next = list[at]
	}
	if at < 0 {
		taken := make([]int, 0, len(list))
		for _, cur := range list {
			taken = append(taken, cur.Hue)
		}
		next.Hue = distinctHue(sig.Agent, taken)
	}
	next.Agent, next.Verb, next.ActedAt = sig.Agent, sig.Verb, now
	next.Pressed = pointedVerb(sig.Verb)
	placed := false
	if sig.Point != nil && sig.Viewport != nil && sig.Viewport.Width > 0 && sig.Viewport.Height > 0 {
		vw, vh := sig.Viewport.Width, sig.Viewport.Height
		x, y := sig.Point.X/vw, sig.Point.Y/vh
		if at >= 0 {
			next.FromX, next.FromY = list[at].drawnAt(now)
		} else {
			next.FromX, next.FromY = x, y
		}
		next.X, next.Y, next.MovedAt, placed = x, y, now, true
		next.Box = nil
		if b := sig.Box; b != nil && b.Width >= 0 && b.Height >= 0 {
			next.Box = &fracBox{X: b.X / vw, Y: b.Y / vh, W: b.Width / vw, H: b.Height / vh}
		}
		next.Label = ""
		if sig.Label != nil {
			next.Label = cutLabel(*sig.Label)
		}
		next.Held = sig.Own && next.Label != ""
		next.Target = ""
		if next.Held {
			next.Target = *sig.Label
		}
	}
	if at < 0 && !placed {
		return list
	}
	out := make([]agentCursor, 0, len(list)+1)
	for i, cur := range list {
		if i != at {
			out = append(out, cur)
		}
	}
	out = append(out, next)
	if len(out) > cursorsPerCard {
		sort.SliceStable(out, func(i, j int) bool { return out[i].ActedAt.Before(out[j].ActedAt) })
		out = append([]agentCursor{}, out[len(out)-cursorsPerCard:]...)
	}
	return out
}

func cutLabel(s string) string {
	if utf8.RuneCountInString(s) <= cursorLabelMax {
		return s
	}
	r := []rune(s)
	return string(r[:cursorLabelMax-1]) + "…"
}

// easeOut is the move's curve (cubic-bezier(0.2, 0.8, 0.2, 1) closely enough).
func easeOut(t float64) float64 { return 1 - math.Pow(1-t, 3) }

// drawnAt is where the cursor is drawn at now, mid-move or at rest.
func (cur agentCursor) drawnAt(now time.Time) (float64, float64) {
	t := float64(now.Sub(cur.MovedAt)) / float64(cursorMove)
	if t >= 1 || cur.MovedAt.IsZero() {
		return cur.X, cur.Y
	}
	if t < 0 {
		t = 0
	}
	e := easeOut(t)
	return cur.FromX + (cur.X-cur.FromX)*e, cur.FromY + (cur.Y-cur.FromY)*e
}

// cursorPhase is how a cursor stands at now.
type cursorPhase int

const (
	cursorActive  cursorPhase = iota // acted within cursorDimAfter
	cursorParked                     // dimmed, its element faintly marked
	cursorFading                     // its agent came to rest: fading, no outline
	cursorResting                    // its agent rests: not drawn, kept for its next run
	cursorGone                       // an unknown agent's, left after cursorLeaveAfter
)

// fadeFrom is when a resting agent's cursor starts to fade: when the agent
// came to rest, or, for an action that arrived after that, once its grace is up.
func (cur agentCursor) fadeFrom() time.Time {
	if cur.RestAt.IsZero() || cur.ActedAt.After(cur.RestAt) {
		return cur.ActedAt.Add(cursorLagGrace)
	}
	return cur.RestAt
}

func (cur agentCursor) phaseAt(now time.Time) cursorPhase {
	idle := now.Sub(cur.ActedAt)
	shown := !cur.Known || cur.Running || now.Before(cur.fadeFrom())
	switch {
	case !cur.Known && idle >= cursorLeaveAfter:
		return cursorGone
	case !shown && now.Sub(cur.fadeFrom()) < cursorFade:
		return cursorFading
	case !shown:
		return cursorResting
	case idle >= cursorDimAfter:
		return cursorParked
	}
	return cursorActive
}

// alphaAt is how opaque the cursor is drawn: full while active, dimmed parked,
// fading from where it stood to nothing once its agent rests.
func (cur agentCursor) alphaAt(now time.Time) float64 {
	switch cur.phaseAt(now) {
	case cursorActive:
		return 1
	case cursorParked:
		return 0.45
	case cursorFading:
		from := cur.fadeFrom()
		base := 1.0
		if from.Sub(cur.ActedAt) >= cursorDimAfter {
			base = 0.45
		}
		return base * (1 - float64(now.Sub(from))/float64(cursorFade))
	}
	return 0
}

// drawn is whether the cursor is on the page at all.
func (p cursorPhase) drawn() bool { return p <= cursorFading }

// liveCursors drops the cursors that have left (resting ones are kept).
func liveCursors(list []agentCursor, now time.Time) []agentCursor {
	out := make([]agentCursor, 0, len(list))
	for _, cur := range list {
		if cur.phaseAt(now) != cursorGone {
			out = append(out, cur)
		}
	}
	return out
}

// placedCursor is a cursor laid out in the frame: where it is drawn, its chip,
// and whether it points off the frame (an edge marker instead of the arrow).
type placedCursor struct {
	agentCursor
	Name   string
	PX, PY float64 // the arrow's tip, frame points (clamped to the frame when off it)
	Off    bool
	// Toward is where an off-frame point lies from its edge dot: "down", "up", "left" or "right".
	Toward string
	// Tethered: stacking moved the chip away from its cursor, so a line ties them.
	Tethered bool
	ChipX    float64
	ChipY    float64
	ChipW    float64
	// Turn is the agent's OWN state (thinking, waiting, replied, idle), read at
	// draw time: a dot on the chip says what it is doing, not only what it did.
	Turn       string
	Phase      cursorPhase
	Alpha      float64
	Box        *fracBox
	BoxVisible bool
}

// chipWidth is the chip's width for its words, as the 10 pt sans measures them roughly.
func chipWidth(words string) float64 {
	// 10 for the state dot before the words.
	return 22 + 6.2*float64(utf8.RuneCountInString(words))
}

// turnDot is an agent's own state as the dot on its chip: white while it works,
// red while it waits on the owner (the app's one red), moss once it has replied,
// grey when idle (and for a phase this build does not know).
func turnDot(turn string) (ui.Color, bool) {
	switch turn {
	case "thinking", "working":
		return ui.RGB(0xff, 0xff, 0xff), true
	case "waiting":
		return ui.RGB(0xc0, 0x39, 0x2b), true
	case "replied", "done":
		return ui.RGB(0x5f, 0x8a, 0x4c), true
	case "idle":
		return ui.RGB(0x8c, 0x83, 0x74), true
	default:
		return ui.RGB(0xff, 0xff, 0xff), false
	}
}

// chipWords is what a cursor's chip says.
func chipWords(name string, cur agentCursor) string {
	if cur.Held {
		// The page said what it is ("L3 · Fix the login"): the verb adds nothing.
		return name + " · " + cur.Label
	}
	if cur.Label != "" {
		return fmt.Sprintf("%s · %s %s", name, cur.Verb, cur.Label)
	}
	return name + " · " + cur.Verb
}

// layoutCursors lays every live cursor out in a frame of fw×fh points: the
// oldest first, so a newer chip that would cover an older one is shifted down
// under it, and the newest is drawn last (on top).
func layoutCursors(list []agentCursor, nameOf func(string) string, fw, fh float64, now time.Time, reduced bool) []placedCursor {
	live := make([]agentCursor, 0, len(list))
	for _, cur := range list {
		if cur.phaseAt(now).drawn() {
			live = append(live, cur)
		}
	}
	sort.SliceStable(live, func(i, j int) bool { return live[i].ActedAt.Before(live[j].ActedAt) })
	out := make([]placedCursor, 0, len(live))
	// Every cursor's mark (arrow and badge) first: a chip keeps clear of the
	// other agents' marks as well as their chips.
	type rect struct{ x, y, w, h float64 }
	marks := make([]rect, len(live))
	for i, cur := range live {
		x, y := cur.drawnAt(now)
		if reduced {
			x, y = cur.X, cur.Y // no motion: where it went, at once
		}
		px, py := x*fw, y*fh
		off := px < 0 || py < 0 || px > fw || py > fh
		inset := 0.0
		if off {
			inset = 8 // the edge dot stands whole inside the frame
		}
		px, py = math.Max(inset, math.Min(fw-inset, px)), math.Max(inset, math.Min(fh-inset, py))
		toward := ""
		if off {
			rx, ry := x*fw, y*fh
			dx := math.Max(rx-fw, 0) - math.Max(-rx, 0)
			dy := math.Max(ry-fh, 0) - math.Max(-ry, 0)
			switch {
			case math.Abs(dy) >= math.Abs(dx) && dy > 0:
				toward = "down"
			case math.Abs(dy) >= math.Abs(dx):
				toward = "up"
			case dx > 0:
				toward = "right"
			default:
				toward = "left"
			}
		}
		out = append(out, placedCursor{agentCursor: cur, PX: px, PY: py, Off: off, Toward: toward, Phase: cur.phaseAt(now), Alpha: cur.alphaAt(now)})
		marks[i] = rect{px - 2, py - 2, 34, 36}
	}
	hits := func(x, y, w, h float64, r rect) bool { return x < r.x+r.w && r.x < x+w && y < r.y+r.h && r.y < y+h }
	for i := range out {
		p := &out[i]
		p.Name = nameOf(p.Agent)
		w := chipWidth(chipWords(p.Name, p.agentCursor))
		cx, cy := p.PX+34, p.PY+16 // right of the badge, as .use-verb sits
		if p.Off {
			cx = p.PX + 10
		}
		if cx+w > fw {
			cx = math.Max(0, p.PX-8-w) // flip to the arrow's left at the right edge
		}
		if cy+chipH > fh {
			cy = math.Max(0, p.PY-chipH-6)
		}
		baseY := cy
		for moved, tries := true, 0; moved && tries < 4*cursorsPerCard; tries++ {
			moved = false
			for j, m := range marks {
				if j != i && hits(cx, cy, w, chipH, m) {
					cy, moved = m.y+m.h+chipGap, true
				}
			}
			for j := 0; j < i; j++ {
				q := out[j]
				if hits(cx, cy, w, chipH, rect{q.ChipX, q.ChipY, q.ChipW, chipH}) {
					cy, moved = q.ChipY+chipH+chipGap, true
				}
			}
		}
		p.Tethered = cy != baseY
		p.ChipX, p.ChipY, p.ChipW = cx, cy, w
		box := p.agentCursor.Box
		p.Box = box
		// The outline goes the moment its agent rests: no row stays marked.
		p.BoxVisible = p.Phase != cursorFading && box != nil && box.X*fw < fw && box.Y*fh < fh && (box.X+box.W)*fw > 0 && (box.Y+box.H)*fh > 0
	}
	return out
}

// ---- the store

// applyUseSignal folds one signal in (desktop use:signal, console "use").
func (s *Store) applyUseSignal(raw json.RawMessage, now time.Time) {
	sig, ok := parseUseSignal(raw)
	if !ok {
		return
	}
	if sig.Verb == holdVerb {
		s.applyHold(sig, now)
		return
	}
	if s.use.cursors == nil {
		s.use.cursors = map[string][]agentCursor{}
	}
	list := bareCursors(withSignal(liveCursors(s.withRunState(s.use.cursors[sig.Card]), now), sig, now))
	if s.plainHue(sig.Card) {
		// The board's page colours each agent by hueOf: the cursor wears the
		// same hue, not a distinct one, so Who and the cursor are one colour.
		for i := range list {
			if list[i].Agent == sig.Agent {
				list[i].Hue = hueOf(sig.Agent)
			}
		}
	}
	s.use.cursors[sig.Card] = list
	s.railPipActed(sig, list, now)
	// The dim and the leave happen with no event: ask for a frame at each.
	s.wakeAfter(cursorDimAfter + 20*time.Millisecond)
	s.wakeAfter(cursorLeaveAfter + 20*time.Millisecond)
}

// applyHold keeps (or, with no point, forgets) the row an agent holds on a board card.
func (s *Store) applyHold(sig useSignalIn, now time.Time) {
	if s.use.holds == nil {
		s.use.holds = map[string]map[string]boardHold{}
	}
	card := s.use.holds[sig.Card]
	vp := sig.Viewport
	if sig.Point == nil || vp == nil || vp.Width <= 0 || vp.Height <= 0 || sig.Box == nil {
		delete(card, sig.Agent)
		return
	}
	if card == nil {
		card = map[string]boardHold{}
		s.use.holds[sig.Card] = card
	}
	h := boardHold{X: sig.Point.X / vp.Width, Y: sig.Point.Y / vp.Height, At: now,
		Box: fracBox{X: sig.Box.X / vp.Width, Y: sig.Box.Y / vp.Height, W: sig.Box.Width / vp.Width, H: sig.Box.Height / vp.Height}}
	if sig.Label != nil {
		h.Label = *sig.Label
	}
	if sig.Line != nil {
		h.Line = *sig.Line
	}
	card[sig.Agent] = h
}

// cursorsOn is a card's cursors as they are drawn: on a board, each parked on
// the line its agent holds (cursorsWithHolds).
func (s *Store) cursorsOn(card string, now time.Time) []agentCursor {
	list := s.use.cursors[card]
	holds := s.use.holds[card]
	if len(holds) == 0 && !s.plainHue(card) {
		return list
	}
	return cursorsWithHolds(list, holds, s.plainHue(card) || len(holds) > 0, now)
}

// cursorsWithHolds is a board's cursors with what its agents hold (a copy).
// An agent acting now (within cursorDimAfter) is where it acts; otherwise it
// parks on the line it holds, made for it when it has not acted here since
// this app started. On a board, a cursor whose agent holds no line does not
// park at all: it never rests on a line it does not hold. Whether each shows
// is still its agent's run state (withRunState).
func cursorsWithHolds(list []agentCursor, holds map[string]boardHold, board bool, now time.Time) []agentCursor {
	fresh := func(agent string) (boardHold, bool) {
		h, ok := holds[agent]
		return h, ok && now.Sub(h.At) < holdStale
	}
	out := make([]agentCursor, 0, len(list)+len(holds))
	has := map[string]bool{}
	for _, cur := range list {
		has[cur.Agent] = true
		h, held := fresh(cur.Agent)
		switch {
		case now.Sub(cur.ActedAt) < cursorDimAfter:
			out = append(out, cur)
		case held:
			out = append(out, cur.parkedOn(h))
		case !board:
			out = append(out, cur)
		}
	}
	agents := make([]string, 0, len(holds))
	for agent := range holds {
		agents = append(agents, agent)
	}
	sort.Strings(agents)
	for _, agent := range agents {
		if h, held := fresh(agent); held && !has[agent] {
			out = append(out, agentCursor{Agent: agent, Hue: hueOf(agent)}.parkedOn(h))
		}
	}
	return out
}

// parkedOn is the cursor resting on a held line: on its Who cell, the row outlined, the chip saying the row.
func (cur agentCursor) parkedOn(h boardHold) agentCursor {
	cur.X, cur.Y, cur.FromX, cur.FromY = h.X, h.Y, h.X, h.Y
	box := h.Box
	cur.Box, cur.Held, cur.Pressed, cur.Verb = &box, true, false, holdVerb
	cur.Label, cur.Target, cur.Line = cutLabel(h.Label), h.Label, h.Line
	return cur
}

// withRunState is the cursors with each agent's run state read in (Known,
// Running, RestAt), as a copy: the stored list never carries it.
func (s *Store) withRunState(list []agentCursor) []agentCursor {
	out := make([]agentCursor, len(list))
	for i, cur := range list {
		_, cur.Known = s.Activity[cur.Agent]
		cur.Running = cur.Known && runningTurn(s.phaseOf(cur.Agent))
		cur.RestAt = s.use.restAt[cur.Agent]
		out[i] = cur
	}
	return out
}

// bareCursors is a list as it is stored: no run state in it.
func bareCursors(list []agentCursor) []agentCursor {
	for i := range list {
		list[i].Known, list[i].Running, list[i].RestAt = false, false, time.Time{}
	}
	return list
}

// runningTurn: the turns in which an agent is at work, and its cursor shows.
func runningTurn(turn string) bool {
	switch turn {
	case "thinking", "working", "waiting":
		return true
	}
	return false
}

// noteRunState keeps when each agent came to rest, from its turn pushes
// (putActivity): a cursor fades from that moment. Running again clears it.
func (s *Store) noteRunState(id, turn string, now time.Time) {
	if runningTurn(turn) {
		delete(s.use.restAt, id)
		return
	}
	if _, resting := s.use.restAt[id]; resting {
		return
	}
	if s.use.restAt == nil {
		s.use.restAt = map[string]time.Time{}
	}
	s.use.restAt[id] = now
	for _, list := range s.use.cursors {
		for _, cur := range list {
			if cur.Agent == id {
				// The fade's last frame comes with no event.
				s.wakeAfter(cursorFade + 20*time.Millisecond)
				return
			}
		}
	}
}

// cursorName is an agent's card name: on the open canvas, else in any machine's fleet.
func (s *Store) cursorName(id string) string {
	if n := s.cardNode(id); n != nil && n.Name != "" {
		return n.Name
	}
	for _, m := range s.Machines {
		if m.Snapshot == nil {
			continue
		}
		for _, ws := range m.Snapshot.Workspaces {
			for _, a := range ws.Agents {
				if a.ID == id && a.Name != "" {
					return a.Name
				}
			}
		}
	}
	return "agent"
}

// ---- drawing

// cursorInk is UseOverlay's --use-ink: hsl(hue 70% 52%).
func cursorInk(hue int) ui.Color {
	r, g, b := hslRGB(float64(hue), 0.70, 0.52)
	return ui.RGB(r, g, b)
}

func hslRGB(h, s, l float64) (uint8, uint8, uint8) {
	c := (1 - math.Abs(2*l-1)) * s
	hp := math.Mod(h/60, 6)
	x := c * (1 - math.Abs(math.Mod(hp, 2)-1))
	var r, g, b float64
	switch {
	case hp < 1:
		r, g = c, x
	case hp < 2:
		r, g = x, c
	case hp < 3:
		g, b = c, x
	case hp < 4:
		g, b = x, c
	case hp < 5:
		r, b = x, c
	default:
		r, b = c, x
	}
	m := l - c/2
	to := func(v float64) uint8 { return uint8(math.Round((v + m) * 255)) }
	return to(r), to(g), to(b)
}

func withAlpha(col ui.Color, a float64) ui.Color {
	col.A = uint8(math.Round(float64(col.A) * a))
	return col
}

var arrowSVG = map[string]*ui.SVG{}

// edgeTriangles are the edge dot's white arrows, in a 10×10 box.
var edgeTriangles = map[string]string{
	"down":  "M1 3 L9 3 L5 8 Z",
	"up":    "M1 7 L9 7 L5 2 Z",
	"right": "M3 1 L3 9 L8 5 Z",
	"left":  "M7 1 L7 9 L2 5 Z",
}

var edgeSVG = map[string]*ui.SVG{}

// edgeArrow is the white arrow on an edge dot, pointing toward the point off the frame.
func edgeArrow(c *ui.Context, toward string) ui.Element {
	d, ok := edgeTriangles[toward]
	if !ok {
		d = edgeTriangles["down"]
	}
	g, ok := edgeSVG[toward]
	if !ok {
		g = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><path d="` + d + `" fill="#ffffff"/></svg>`))
		edgeSVG[toward] = g
	}
	return ui.Image(c, g).Size(10, 10)
}

// drawTether is a 1.5 pt line from (x1,y1) to (x2,y2), in page-box points.
func drawTether(c *ui.Context, col ui.Color, x1, y1, x2, y2 float64) {
	minX, minY := math.Min(x1, x2)-2, math.Min(y1, y2)-2
	w, h := math.Abs(x2-x1)+4, math.Abs(y2-y1)+4
	svg := fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="%.0f" height="%.0f" viewBox="0 0 %.1f %.1f"><line x1="%.1f" y1="%.1f" x2="%.1f" y2="%.1f" stroke="#%02x%02x%02x" stroke-opacity="%.2f" stroke-width="1.5" stroke-linecap="round"/></svg>`,
		math.Ceil(w), math.Ceil(h), w, h, x1-minX, y1-minY, x2-minX, y2-minY, col.R, col.G, col.B, float64(col.A)/255)
	g, err := ui.ParseSVG([]byte(svg))
	if err != nil {
		return
	}
	At(ui.Image(c, g).Size(float32(w), float32(h)), minX, minY)
}

// cursorArrow is the renderer's arrow (.use-arrow): the hue, a white edge.
func cursorArrow(c *ui.Context, col ui.Color) ui.Element {
	key := fmt.Sprintf("%02x%02x%02x", col.R, col.G, col.B)
	g, ok := arrowSVG[key]
	if !ok {
		g = ui.MustParseSVG([]byte(fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="20" viewBox="0 0 16 20"><path d="M1 1 L1 16 L5 12 L8 19 L11 17.6 L8 11 L14 11 Z" fill="#%s" stroke="#ffffff" stroke-width="1.4" stroke-linejoin="round"/></svg>`, key)))
		arrowSVG[key] = g
	}
	return ui.Image(c, g).Size(16, 20)
}

// drawCursors draws a card's cursors over its frame, which stands at fx,fy
// (fw×fh) in the page box. Nothing here takes a press: the page keeps its input.
func (s *Store) drawCursors(c *ui.Context, card string, fx, fy, fw, fh float32) {
	if s.cursorsOwnedByPage(card) {
		return
	}
	s.drawCursorList(c, s.cursorsOn(card, c.Now()), fx, fy, fw, fh)
}

// drawCursorList draws these cursors over a frame at fx,fy (fw×fh).
func (s *Store) drawCursorList(c *ui.Context, list []agentCursor, fx, fy, fw, fh float32) {
	if len(list) == 0 || fw <= 0 || fh <= 0 {
		return
	}
	now := c.Now()
	reduced := c.Preferences().ReduceMotion
	placed := layoutCursors(s.withRunState(list), s.cursorName, float64(fw), float64(fh), now, reduced)
	for i := range placed {
		// The agent's own turn state, not the cursor's: a waiter reads red even
		// while its cursor sits still on the line it holds.
		placed[i].Turn = s.phaseOf(placed[i].Agent)
	}
	moving := false
	for _, p := range placed {
		if p.Phase == cursorFading || !reduced && (now.Sub(p.MovedAt) < cursorMove || (p.Pressed && now.Sub(p.ActedAt) < cursorRipple)) {
			moving = true
		}
	}
	for _, p := range placed {
		drawCursor(c, p, fx, fy, fw, fh, now, reduced)
	}
	if moving {
		c.Invalidate()
	}
}

func drawCursor(c *ui.Context, p placedCursor, fx, fy, fw, fh float32, now time.Time, reduced bool) {
	ink := cursorInk(p.Hue)
	a := p.Alpha
	// The element it acted on: outlined in its hue over a light wash; parked, a faint mark.
	if p.Box != nil && p.BoxVisible {
		bx, by := float64(fx)+p.Box.X*float64(fw), float64(fy)+p.Box.Y*float64(fh)
		bw, bh := p.Box.W*float64(fw), p.Box.H*float64(fh)
		wash, line := 0.14, 0.9
		if p.Phase == cursorParked {
			wash, line = 0.05, 0.4
		}
		At(ui.Box(c).Size(float32(bw)+4, float32(bh)+4).Radius(4).Background(withAlpha(ink, wash)).Border(1.5, withAlpha(ink, line)), bx-2, by-2) // round: an agent's pointer over a web page, not app chrome
	}
	x, y := float64(fx)+p.PX, float64(fy)+p.PY
	if p.Pressed && p.Phase == cursorActive && !reduced {
		if t := float64(now.Sub(p.ActedAt)) / float64(cursorRipple); t < 1 {
			r := 14 * (0.3 + 1.3*t)
			At(ui.Box(c).Size(float32(2*r), float32(2*r)).Radius(float32(r)).Border(2, withAlpha(ink, 0.9*(1-t))), x-r, y-r) // round: an agent's pointer over a web page, not app chrome
		}
	}
	if p.Tethered {
		// The chip stacking moved away: a thin line in its hue back to its own badge.
		drawTether(c, withAlpha(ink, 0.8*a), x+21, y+23, float64(fx)+p.ChipX, float64(fy)+p.ChipY+chipH/2)
	}
	if p.Off {
		// Off the frame: a dot on the edge it lies past, in the hue, its arrow
		// pointing where the agent acts ("acting down there").
		At(ui.Box(c).Size(16, 16).Radius(8).Background(withAlpha(ink, a)).Border(1.5, ui.RGB(0xff, 0xff, 0xff)).Children(func() { // round: an agent's pointer over a web page, not app chrome
			At(edgeArrow(c, p.Toward), 3, 3)
		}), x-8, y-8)
	} else {
		At(cursorArrow(c, ink).Opacity(float32(a)), x-1, y-1)
		// The badge: the name's first letter (.use-badge).
		initial := "?"
		if r, _ := utf8.DecodeRuneInString(p.Name); r != utf8.RuneError {
			initial = string(r)
		}
		At(ui.Box(c).Size(18, 18).Radius(9).Background(withAlpha(ink, a)).Border(1.5, ui.RGB(0xff, 0xff, 0xff)).Children(func() { // round: an agent's pointer over a web page, not app chrome
			ui.Text(c, initial).FontSize(10).FontWeight(600).TextColor(ui.RGB(0xff, 0xff, 0xff)).Absolute().Left(0).Right(0).Top(2).TextAlign(ui.Center)
		}), x+12, y+14)
	}
	// The chip: who and what (.use-verb), held while it parks, so the crew stays legible.
	words := chipWords(p.Name, p.agentCursor)
	At(ui.Box(c).Height(chipH).Width(float32(p.ChipW)).Radius(8).Background(withAlpha(ink, a)).Children(func() { // round: an agent's pointer over a web page, not app chrome
		ui.Text(c, words).FontSize(10).TextColor(ui.RGB(0xff, 0xff, 0xff)).NoWrap().Absolute().Left(17).Top(1)
	}), float64(fx)+p.ChipX, float64(fy)+p.ChipY)
	// What the agent itself is doing: a dot before its name, white while it
	// works, red while it waits on the owner, moss once it has replied.
	if dot, ok := turnDot(p.Turn); ok {
		At(ui.Box(c).Size(7, 7).Radius(4).Background(withAlpha(dot, a)).Border(1, withAlpha(ui.RGB(0xff, 0xff, 0xff), 0.9*a)), float64(fx)+p.ChipX+7, float64(fy)+p.ChipY+5) // round: an agent's pointer over a web page, not app chrome
	}
}
