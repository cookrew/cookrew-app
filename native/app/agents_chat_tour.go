package app

import (
	"fmt"

	"github.com/egoist/mygo/ui"
)

// The new Agents page's first-time tour (owner 12-10: 「再加一个新手引导」): five steps, each a
// ring round one station and a card beside it, Back / Next / Skip and Esc. It runs once, by
// itself, the first time the page shows (the feed head's pills are gone, owner 12-10); seen is
// kept in the shell's prefs (shell_state.go · cookrew.agents-chat-tour).

type chatTourStep struct {
	key         string // the station's mark (chatTourMark)
	title, body string
}

func chatTourSteps(phone bool) []chatTourStep {
	bench := chatTourStep{"side", "Bench & Shelf", "Every agent of the room on top, every artifact under it. Drag the line between them, or the panel's right edge, to resize. Press an agent to talk to it."}
	if phone {
		bench = chatTourStep{"side", "The bench", "Agents at rest wait here. Tap one to open it in full."}
	}
	return []chatTourStep{
		bench,
		{"feed", "The conversation", "Agents at work, and replies you have not read, newest at the bottom. A reply stays until you press Got it on it, or reply to it."},
		{"hitl", "Needs you", "An agent waiting on you, or holding a reply you have not read, waits in the bar's box over the composer: press its face and the conversation jumps to its message, its question opening in the box."},
		{"pinned", "The artifact card", "An artifact opens as a card beside the conversation; with none opened it is the pinned one, the coboard. » hides it and the « key at the edge brings it back; ⛶ shows the page alone, full screen."},
		{"composer", "The box", "Your words go to the agent picked here, or start a new agent when no one is picked."},
	}
}

// chatTourMark keeps where a station stood last frame, for the tour's ring.
func (s *Store) chatTourMark(key string, el ui.Element) {
	if !s.chatTour.on {
		return
	}
	if s.chatTour.at == nil {
		s.chatTour.at = map[string]ui.Rect{}
	}
	if r := el.Bounds(); r.W > 0 && r.H > 0 {
		s.chatTour.at[key] = r
	}
}

type chatTourState struct {
	on   bool
	step int
	at   map[string]ui.Rect // window DIPs, the previous frame's
}

// chatTourStart runs the tour from its first step.
func (s *Store) chatTourStart() { s.chatTour = chatTourState{on: true} }

// chatTourEnd ends it, seen for good.
func (s *Store) chatTourEnd() {
	s.chatTour.on = false
	if s.shell.chatTour != "done" {
		s.shell.chatTour = "done"
		s.saveShellPrefs()
	}
}

// chatTourView draws the step's ring and card over the stage, w×h. The first page the tour
// has not been seen on starts it.
func (s *Store) chatTourView(c *ui.Context, k Ink, w, h float64) {
	// It runs on a store that has somewhere to remember it was seen: a bare store (a test's) would see it every launch.
	if s.shell.chatTour != "done" && !s.chatTour.on && !s.firstShowing() && s.shell.prefs != "" {
		s.chatTourStart()
	}
	if !s.chatTour.on {
		return
	}
	phone := p6Narrow(w)
	steps := chatTourSteps(phone)
	if s.chatTour.step >= len(steps) {
		s.chatTourEnd()
		return
	}
	st := steps[s.chatTour.step]
	// The stage's own place in the window: the marks are in window DIPs.
	layer := ui.Box(c.Key("chat-tour")).Absolute().Left(0).Top(0).Size(f32(w), f32(h)).ZIndex(70).PassThrough()
	origin := layer.Bounds()
	target, ok := s.chatTour.at[st.key]
	if !ok && st.key == "hitl" {
		target, ok = s.chatTour.at["composer"] // no one waits now: where they would stand
	}
	layer.Children(func() {
		cw := min(320.0, w-24)
		if !ok || origin.W == 0 {
			// Its station is not on screen (a folded panel, an empty box): the card stands at the
			// foot, without a ring, rather than holding the tour.
			s.chatTourCard(c, k, st, len(steps), max(12, w-cw-12), max(12, h-190-12), cw)
			return
		}
		x, y := float64(target.X-origin.X), float64(target.Y-origin.Y)
		tw, th := float64(target.W), float64(target.H)
		// The ring round the station, and a scrim over the rest the theme's own way (no dimming shadow:
		// a corner the theme draws).
		ui.Box(c).Absolute().Left(0).Top(0).Size(f32(w), f32(h)).Background(withAlpha(k.Ink, 0.10)).PassThrough()
		ui.Box(c).Absolute().Left(f32(x-4)).Top(f32(y-4)).Size(f32(tw+8), f32(th+8)).Radius(k.R(12)).
			Border(2, k.Seal).PassThrough()
		cx, cy := chatTourCard(x, y, tw, th, cw, 190, w, h)
		s.chatTourCard(c, k, st, len(steps), cx, cy, cw)
	})
	if c.Shortcut(0, ui.KeyEscape) {
		s.chatTourEnd()
	}
}

// chatTourCard places a card cw×ch beside a target: right of it, else left, else under, else
// over, kept inside the stage.
func chatTourCard(x, y, tw, th, cw, ch, w, h float64) (float64, float64) {
	const gap, edge = 14.0, 12.0
	clampX := func(v float64) float64 { return max(edge, min(v, w-cw-edge)) }
	clampY := func(v float64) float64 { return max(edge, min(v, h-ch-edge)) }
	switch {
	case x+tw+gap+cw+edge <= w:
		return x + tw + gap, clampY(y)
	case x-gap-cw >= edge:
		return x - gap - cw, clampY(y)
	case y+th+gap+ch+edge <= h:
		return clampX(x), y + th + gap
	default:
		return clampX(x), clampY(y - gap - ch)
	}
}

func (s *Store) chatTourCard(c *ui.Context, k Ink, st chatTourStep, n int, x, y, cw float64) {
	i := s.chatTour.step
	inner := f32(cw) - 32
	ui.Column(c.Key("chat-tour-card")).Absolute().Left(f32(x)).Top(f32(y)).Width(f32(cw)).Padding(14, 16).Gap(6).
		Radius(k.R(14)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 12, 32, 0, k.shadow(k.Shadow)).
		Label(st.title).Children(func() {
		chatCaption(c, k, fmt.Sprintf("NEW AGENTS PAGE · %d OF %d", i+1, n), k.SealText)
		ui.Text(c, st.title).Font(k.face()).FontSize(15).FontWeight(600).TextColor(k.Ink).Wrap().Width(inner)
		ui.Text(c, st.body).Font(k.face()).FontSize(13).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Width(inner)
		ui.Row(c).Gap(6).Margin(6, 0, 0, 0).AlignItems(ui.Center).Children(func() {
			hintButton(c, k, "Skip", false, s.chatTourEnd)
			ui.Spacer(c)
			if i > 0 {
				hintButton(c, k, "Back", false, func() { s.chatTour.step-- })
			}
			next := "Next"
			if i == n-1 {
				next = "Done"
			}
			hintButton(c, k, next, true, func() {
				if s.chatTour.step++; s.chatTour.step >= n {
					s.chatTourEnd()
				}
			})
		})
	})
}
