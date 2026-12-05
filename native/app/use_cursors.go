package app

import (
	"encoding/json"
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE AGENTS' CURSORS OVER A CARD'S PAGE (UseOverlay.tsx · cursors,
// use-cursors.ts). When an agent drives a card through `cookrew browser`, the
// Mac mints a UseSignal (shared/use-signal.ts): which agent, which card, and,
// for a pointed action (click, fill, type into a field), the point in the
// page's viewport. Every place that casts the card draws one cursor per agent
// where it last acted, in its own hue with its name, until it goes quiet: it
// stands CURSOR_IDLE_MS, then fades over CURSOR_RETURN_MS. Several agents on
// one page are several cursors, so the owner sees who holds which line.

const (
	cursorIdle   = 2600 * time.Millisecond // use-cursors.ts · CURSOR_IDLE_MS
	cursorReturn = 700 * time.Millisecond  // use-cursors.ts · CURSOR_RETURN_MS
)

// useNow is the cursors' clock (a test sets it).
var useNow = time.Now

// useCursor is one agent's last pointed action on one card.
type useCursor struct {
	agent string
	// The point as a fraction of the page's viewport, so any frame size can place it.
	fx, fy float64
	verb   string
	at     time.Time
}

// shownCursor is a cursor as a frame draws it.
type shownCursor struct {
	name   string
	hue    int
	fx, fy float64
	alpha  float32
}

type useSignalWire struct {
	Agent string `json:"agent"`
	Card  string `json:"card"`
	Verb  string `json:"verb"`
	Point *struct {
		X float64 `json:"x"`
		Y float64 `json:"y"`
	} `json:"point"`
	Viewport *struct {
		Width  float64 `json:"width"`
		Height float64 `json:"height"`
	} `json:"viewport"`
}

// applyUseSignal takes one signal. An action with no place (a key, a navigate)
// keeps the agent where it last pointed and wakes it there; with no place yet, it draws nothing.
func (s *Store) applyUseSignal(payload json.RawMessage) {
	var w useSignalWire
	if json.Unmarshal(payload, &w) != nil || w.Agent == "" || w.Card == "" {
		return
	}
	if s.useCur == nil {
		s.useCur = map[string]map[string]useCursor{}
	}
	byAgent := s.useCur[w.Card]
	if byAgent == nil {
		byAgent = map[string]useCursor{}
		s.useCur[w.Card] = byAgent
	}
	now := useNow()
	cur, had := byAgent[w.Agent]
	if w.Point != nil && w.Viewport != nil && w.Viewport.Width > 0 && w.Viewport.Height > 0 {
		cur = useCursor{agent: w.Agent, fx: clamp01(w.Point.X / w.Viewport.Width), fy: clamp01(w.Point.Y / w.Viewport.Height)}
	} else if !had {
		return
	}
	cur.verb, cur.at = w.Verb, now
	byAgent[w.Agent] = cur
	// The page is redrawn when the cursor starts to fade: a still screen asks for no frames before.
	if s.update != nil {
		time.AfterFunc(cursorIdle, func() { s.update(func() {}) })
	}
}

func clamp01(v float64) float64 { return math.Max(0, math.Min(1, v)) }

// cursorsOn is the cursors a frame of the card draws now; the gone are forgotten.
func (s *Store) cursorsOn(card string) []shownCursor {
	byAgent := s.useCur[card]
	if len(byAgent) == 0 {
		return nil
	}
	now := useNow()
	var out []shownCursor
	for id, cur := range byAgent {
		age := now.Sub(cur.at)
		if age >= cursorIdle+cursorReturn {
			delete(byAgent, id)
			continue
		}
		alpha := float32(1)
		if age > cursorIdle {
			alpha = float32(1 - float64(age-cursorIdle)/float64(cursorReturn))
		}
		out = append(out, shownCursor{name: s.useAgentName(id), hue: hueOf(id), fx: cur.fx, fy: cur.fy, alpha: alpha})
	}
	return out
}

// useAgentName is the acting agent's name on this machine, else its id.
func (s *Store) useAgentName(id string) string {
	for _, ws := range s.localWorkspaces() {
		for _, a := range ws.Agents {
			if a.ID == id {
				return a.Name
			}
		}
	}
	return id
}

// drawCursors draws the cursors inside the frame's letterbox (fx, fy, fw, fh in the view).
func drawCursors(c *ui.Context, cursors []shownCursor, fx, fy, fw, fh float32) {
	fading := false
	for _, cur := range cursors {
		x := float64(fx) + cur.fx*float64(fw)
		y := float64(fy) + cur.fy*float64(fh)
		hue := hslColor(float64(cur.hue), 0.7, 0.45)
		if cur.alpha < 1 {
			fading = true
		}
		// The arrow (UseOverlay.tsx · .use-cursor svg): its tip on the point, a paper ring.
		At(ui.Box(c).Size(16, 20).PassThrough().Opacity(cur.alpha).ZIndex(4).Draw(func(p *ui.Painter, r ui.Rect) {
			var arrow ui.Path
			arrow.MoveTo(r.X, r.Y).LineTo(r.X, r.Y+15).LineTo(r.X+4, r.Y+11.5).LineTo(r.X+7, r.Y+18).
				LineTo(r.X+9.5, r.Y+17).LineTo(r.X+6.5, r.Y+10.5).LineTo(r.X+11.5, r.Y+10.5).Close()
			p.FillPath(&arrow, hue)
			p.StrokePath(&arrow, 1.2, ui.RGB(255, 255, 255))
		}), x, y)
		// Its name on a chip of its hue, under and right of the tip.
		At(ui.Box(c).Padding(1, 6).Radius(4).Background(hue).PassThrough().Opacity(cur.alpha).ZIndex(4).Children(func() {
			ui.Text(c, cur.name).Font(Sans).FontSize(10).FontWeight(600).TextColor(ui.RGB(255, 255, 255)).NoWrap()
		}), x+12, y+16)
	}
	if fading {
		c.Invalidate()
	}
}

// hslColor is CSS hsl(h s l) as a colour.
func hslColor(h, sat, light float64) ui.Color {
	ch := (1 - math.Abs(2*light-1)) * sat
	hp := math.Mod(h/60, 6)
	x := ch * (1 - math.Abs(math.Mod(hp, 2)-1))
	var r, g, b float64
	switch {
	case hp < 1:
		r, g = ch, x
	case hp < 2:
		r, g = x, ch
	case hp < 3:
		g, b = ch, x
	case hp < 4:
		g, b = x, ch
	case hp < 5:
		r, b = x, ch
	default:
		r, b = ch, x
	}
	m := light - ch/2
	to := func(v float64) uint8 { return uint8(math.Round((v + m) * 255)) }
	return ui.RGB(to(r), to(g), to(b))
}
