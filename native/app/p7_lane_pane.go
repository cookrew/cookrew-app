package app

import (
	"context"
	"fmt"
	"math"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// LanePane.tsx: the card menu's LANE pane (CardMenu → LANE). In the shared
// tree, a name and OPEN LANE; in a lane, where it stands (branch → base,
// unlanded, behind, uncommitted, in conflict), LAND / LAND & CLOSE / CLOSE,
// AUTO-LAND after each turn, and the last landing's answer. styles.css ·
// .cr-cardmenu-pane.col, .cr-lane-*.

// p7LaneW is the pane's inside: the menu's 248 less its 10 a side.
const p7LaneW = 228.0

// p7LandWords is landWords: what a landing answered, in the lane's words.
// The gate is named when the answer carries it (Go cannot tell a missing gate
// from a null one, so a nil gate says nothing).
func p7LandWords(a source.LandResult) string {
	gate := ""
	if a.Gate != nil {
		gate = " · gate: " + *a.Gate
	}
	files := func(lead string) string {
		if len(a.Files) == 0 {
			return ""
		}
		return lead + strings.Join(a.Files, ", ")
	}
	if a.OK {
		s := ""
		if a.Commits != 1 {
			s = "s"
		}
		closed := ""
		if a.Closed {
			closed = ", lane closed"
		}
		return fmt.Sprintf("Landed %d commit%s → %s%s%s", a.Commits, s, a.Landed, closed, gate)
	}
	switch a.Reason {
	case "dirty":
		return "Uncommitted changes in the lane — the agent's part is to commit" + files(": ")
	case "conflict":
		return "Conflict in the lane" + files(": ") + " — resolve there, commit, LAND again"
	case "main-dirty":
		return "The shared tree has uncommitted edits" + files(": ") + " — nobody should edit there"
	case "main-branch":
		d := ""
		if a.Detail != "" {
			d = " (" + a.Detail + ")"
		}
		return "The shared tree is not on the base branch" + d
	case "gate":
		g, d := "", ""
		if a.Gate != nil && *a.Gate != "" {
			g = " (" + *a.Gate + ")"
		}
		if a.Detail != "" {
			d = ":\n" + a.Detail
		}
		return "The gate failed in the lane" + g + d
	case "nothing":
		return "Nothing to land — the lane has no commits base does not"
	}
	if a.Detail != "" {
		return a.Detail
	}
	return "Not a lane"
}

// p7Lines is how many lines text takes at size in w (the box pinned to them,
// as MyGo's floor of 1.32 would otherwise grow a 12.75 or 14 line).
func p7Lines(c *ui.Context, k Ink, text string, size, w float32) float32 {
	n := float32(0)
	for _, para := range strings.Split(text, "\n") {
		tw, _ := c.MeasureText(0, ui.Span{Text: para, Font: k.mono(), Size: size})
		n += max(1, float32(math.Ceil(float64(tw/w))))
	}
	return n
}

// p7MenuHint is .cr-cardmenu-hint: 8.5px on 12.75, 10 in, ink-soft.
func p7MenuHint(c *ui.Context, k Ink, text string) {
	ui.Text(c, text).Font(k.mono()).FontSize(8.5).LineHeight(1.5).TextColor(k.InkSoft).Wrap().Width(p7LaneW).Padding(9, 10, 11, 10) // the mono 1px low: lifted, its box kept
}

// p7LaneFact is .cr-lane-fact: 10px on its 1px edge (the CSS's 1.5 at ×1), radius 3.
func p7LaneFact(c *ui.Context, k Ink, text, tone string) {
	fg, edge := k.Muted, k.Hair2
	switch tone {
	case "warn":
		fg, edge = k.Ink, k.SealText
	case "bad":
		fg, edge = ui.RGB(0x8a, 0x2a, 0x1a), ui.RGB(0xb0, 0x4a, 0x36)
	}
	ui.Box(c).Height(17).Padding(0, 7).Radius(k.R(3)).InsetShadow(0, 0, 0, 1, edge).Justify(ui.Center).Shrink(0).Children(func() {
		ui.Text(c, text).Font(k.mono()).FontSize(10).TextColor(fg).NoWrap().Padding(0, 0, 2, 0) // the mono 1px low here
	})
}

// p7LanePane draws the pane; m carries its lanes, read once per visit.
func (s *Store) p7LanePane(c *ui.Context, k Ink, m *cardMenu, n *Card) {
	src, ok := s.src.(source.Lanes)
	if !ok {
		return
	}
	id, cwd := n.ID, n.Cwd
	refresh := func() {
		cardCall(s, func(ctx context.Context) ([]source.LaneInfo, error) { return src.ListLanes(ctx, cwd) }, func(list []source.LaneInfo, err error) {
			if err != nil {
				m.error = err.Error()
				return
			}
			if list == nil {
				list = []source.LaneInfo{}
			}
			m.p7Lanes = list
		})
	}
	if !m.p7LanesAsked {
		m.p7LanesAsked = true
		refresh()
	}
	run := func(op func(context.Context) error, closeAfter bool) {
		if m.busy {
			return
		}
		m.busy, m.error = true, ""
		cardCall(s, func(ctx context.Context) (struct{}, error) { return struct{}{}, op(ctx) }, func(_ struct{}, err error) {
			m.busy = false
			switch {
			case err != nil:
				m.error = err.Error()
			case closeAfter:
				s.cards.menu = nil
			default:
				refresh()
			}
		})
	}
	land := func(closeLane bool) {
		if m.busy {
			return
		}
		m.busy, m.error = true, ""
		cardCall(s, func(ctx context.Context) (source.LandResult, error) { return src.LandLane(ctx, id, closeLane) }, func(r source.LandResult, err error) {
			m.busy = false
			if err != nil {
				m.error = err.Error()
				return
			}
			m.p7Answer = &r
			if r.OK && closeLane {
				s.cards.menu = nil
				return
			}
			refresh()
		})
	}
	if m.p7Lanes == nil && m.error == "" {
		ui.Column(c).Width(248).Children(func() { p7MenuHintAt(c, k, "Reading the repo…", 248) })
		return
	}
	if m.p7Lanes != nil && len(m.p7Lanes) == 0 {
		ui.Column(c).Width(248).Children(func() { p7MenuHintAt(c, k, "Not a git repo — a lane needs one.", 248) })
		return
	}
	var mine, shared *source.LaneInfo
	for i := range m.p7Lanes {
		if m.p7Lanes[i].Path == cwd && mine == nil {
			mine = &m.p7Lanes[i]
		}
		if m.p7Lanes[i].IsMain && shared == nil {
			shared = &m.p7Lanes[i]
		}
	}
	inLane := mine != nil && !mine.IsMain
	ui.Column(c).Width(248).Padding(8, 10).Gap(6).Children(func() {
		if !inLane {
			on := ""
			if shared != nil && shared.Branch != "" {
				on = " on " + shared.Branch
			}
			p7MenuHint(c, k, "In the shared tree"+on+". A lane is a worktree of its own, on its own branch; this agent moves there and its work lands back by a press here, never by a prompt.")
			// .tf-input: 28 high on the rule, 5/8 in (the 1px edge inside), 12px.
			in := imeTextInputBase(c.Key("menu-lane-in"), &m.draft).Placeholder("lane name").Font(k.mono()).FontSize(12).TextColor(k.Ink).
				PlaceholderColor(k.Muted).CaretColor(k.Ink).Width(p7LaneW).Height(28).Padding(0, 9).Background(k.Card).
				InsetShadow(0, 0, 0, 1, k.Rule).Label("Lane name").AutoFocus()
			name := strings.TrimSpace(m.draft)
			openLane := func() {
				if name != "" {
					run(func(ctx context.Context) error { return src.OpenLane(ctx, id, name) }, true)
				}
			}
			if in.Submitted() {
				openLane()
			}
			word := "OPEN LANE"
			if m.busy {
				word = "…"
			}
			// Stretched, its words where an inline-flex button keeps them: at the start.
			p7Button(c, k, word, false, m.busy || name == "", openLane).Width(p7LaneW).AlignItems(ui.Start)
		} else {
			// .cr-lane-state: wraps, 6 apart either way.
			ui.Row(c).Width(p7LaneW).Wrap().Gap(6).AlignItems(ui.Center).Children(func() {
				branch := mine.Branch
				if branch == "" {
					branch = "detached"
				}
				ui.Text(c, branch).Font(k.mono()).FontSize(11).FontWeight(700).TextColor(k.Ink).NoWrap().Height(17).Padding(1, 0, 0, 0)
				ui.Text(c, "→ "+mine.Base).Font(k.mono()).FontSize(11).TextColor(k.Muted).NoWrap().Height(17).Padding(1, 0, 0, 0)
				tone := ""
				if mine.Ahead > 0 {
					tone = "warn"
				}
				p7LaneFact(c, k, fmt.Sprintf("%d unlanded", mine.Ahead), tone)
				if mine.Behind > 0 {
					p7LaneFact(c, k, fmt.Sprintf("%d behind", mine.Behind), "")
				}
				if mine.Dirty {
					p7LaneFact(c, k, "uncommitted", "warn")
				}
				if len(mine.Conflicts) > 0 {
					p7LaneFact(c, k, fmt.Sprintf("%d in conflict", len(mine.Conflicts)), "bad")
				}
			})
			if len(mine.Conflicts) > 0 {
				p7MenuHint(c, k, "Resolve in the lane, commit, then LAND again: "+strings.Join(mine.Conflicts, ", "))
			} else {
				steadyGap(c) // the hint comes and goes with a read: LAND keeps its place
			}
			ui.Row(c).Width(p7LaneW).Wrap().Gap(6).Children(func() {
				word := "LAND"
				if m.busy {
					word = "…"
				}
				p7Button(c, k, word, true, m.busy || mine.Ahead == 0, func() { land(false) })
				p7Button(c, k, "LAND & CLOSE", false, m.busy || mine.Ahead == 0, func() { land(true) })
				p7Button(c, k, "CLOSE", false, m.busy, func() {
					run(func(ctx context.Context) error { return src.CloseLane(ctx, id) }, true)
				})
			})
			// .cr-check.cr-lane-auto: the page's checkbox, 6 in, the words 6 after it.
			auto := n.LaneAutoLand
			ui.Row(c).Height(19).Gap(6).AlignItems(ui.Center).Margin(0, 0, 0, 6).Label("AUTO-LAND after each turn").OnClick(func() {
				if !m.busy {
					next := !auto
					run(func(ctx context.Context) error { return src.AutoLand(ctx, id, next) }, false)
				}
			}).Children(func() {
				ui.Box(c).Size(13, 13).Margin(0, 3, 0, 4).Radius(k.R(3)).Background(ui.RGB(255, 255, 255)).InsetShadow(0, 0, 0, 1, ui.RGB(118, 118, 118).Alpha(.6)).
					Justify(ui.Center).AlignItems(ui.Center).Shrink(0).Children(func() {
					if auto {
						k.CrGlyph(c, "check", k.Ink, 10)
					}
				})
				ui.Text(c, "AUTO-LAND after each turn").Font(k.mono()).FontSize(11).LetterSpacing(k.track(.66)).TextColor(k.InkSoft).NoWrap()
			})
		}
		answer := m.p7Answer
		if answer == nil {
			answer = n.LaneLast
		}
		if answer != nil {
			// .cr-lane-answer: pre-wrapped 11px on 14, 6/8 in on its edge, the page's cream.
			edge := ui.RGB(0xb0, 0x4a, 0x36)
			if answer.OK {
				edge = ui.RGB(0x6b, 0xbe, 0x58)
			}
			words := p7LandWords(*answer)
			lines := p7Lines(c, k, words, 11, p7LaneW-18)
			ui.Box(c).Width(p7LaneW).Height(14*lines+14).Padding(6, 9).Radius(k.R(3)).Background(k.Paper).InsetShadow(0, 0, 0, 1, edge).Label("status").Children(func() {
				ui.Text(c, words).Font(k.mono()).FontSize(11).TextColor(k.Ink).Wrap().Width(p7LaneW - 18).Height(14 * lines)
			})
		} else {
			steadyGap(c)
		}
	})
}

// p7MenuHintAt is a hint straight in the menu (no pane round it), w wide.
func p7MenuHintAt(c *ui.Context, k Ink, text string, w float32) {
	ui.Text(c, text).Font(k.mono()).FontSize(8.5).LineHeight(1.5).TextColor(k.InkSoft).Wrap().Width(w).Padding(9, 10, 11, 10)
}
