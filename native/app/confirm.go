package app

import (
	"context"
	"time"

	"github.com/egoist/mygo/ui"
)

// Closing a card asks first (ConfirmClose.tsx, confirm-close.ts · closePrompt):
// a sheet over the whole window, its title, what is closing and what that
// costs, Cancel and the close itself. Escape or a press on the scrim cancels.

var harnessNames = map[string]string{
	"claude": "Claude Code", "codex": "Codex", "opencode": "OpenCode", "pi": "Pi",
	"agy": "Antigravity CLI", "devin": "Devin", "dsh": "DeepSeek Harness", "alma": "Alma",
}

type closePrompt struct{ title, subject, consequence, confirm string }

// itemClosePrompt is closePrompt for a note or a browser (secret notes ask in their own words: not ported).
func itemClosePrompt(n Card) closePrompt {
	if n.Kind == "browser" {
		tabs := len(n.Tabs)
		if tabs == 0 {
			tabs = 1
		}
		return closePrompt{"Close this browser?", n.Name, countOf(tabs, "tab") + " will close. Pages can be opened again.", "Close browser"}
	}
	line := firstLine(n.Content)
	if line == "" {
		return closePrompt{"Delete this note?", "Empty note", "Nothing is written in it yet.", "Delete note"}
	}
	return closePrompt{"Delete this note?", line, "Its text is not kept anywhere else.", "Delete note"}
}

// closePromptOf is closePrompt for an agent (a terminal card).
func (s *Store) closePromptOf(a FleetAgent) closePrompt {
	if isShell(a) {
		subject := a.Name
		if dir := s.shellFolder(a.ID); dir != "" {
			subject += " · " + dir
		}
		return closePrompt{"Remove this shell?", subject, "Whatever still runs in it stops. Its output is not kept.", "Remove shell"}
	}
	preset, role, orch := harnessNames[a.Harness], "", a.Orch
	if preset == "" {
		preset = a.Harness
	}
	if s.Workspace != nil {
		for _, n := range s.Workspace.Nodes {
			if n.ID == a.ID && n.Kind == "terminal" {
				if n.Preset != "" {
					preset = n.Preset
				}
				if n.Role != nil {
					role = " · " + *n.Role
				}
				orch = n.Orch
			}
		}
	}
	subject := a.Name + " · " + preset + role
	if orch {
		subject += " · ORCH"
	}
	phase := a.Phase
	if act := s.activityOf(a); act != nil {
		phase = act.Phase
	}
	consequence := "Ends its session. You can recover the agent from Agents."
	switch phase {
	case "thinking":
		consequence = "It is working right now — that turn is lost. You can recover the agent from Agents."
	case "waiting":
		consequence = "It is waiting on you — that question goes unanswered. You can recover the agent from Agents."
	}
	return closePrompt{"Retire this agent?", subject, consequence, "Retire agent"}
}

// confirmClose draws the sheet for s.closing, over everything.
func (s *Store) confirmClose(c *ui.Context, k Ink, ww, wh float32) {
	var agent *FleetAgent
	if ws := s.openWorkspace(); ws != nil {
		for i := range ws.Agents {
			if ws.Agents[i].ID == s.closing {
				agent = &ws.Agents[i]
			}
		}
	}
	var p closePrompt
	switch card := s.itemCard(s.closing); {
	case agent != nil:
		p = s.closePromptOf(*agent)
	case card != nil && (card.Kind == "note" || card.Kind == "browser"):
		p = itemClosePrompt(*card)
	default:
		s.closing = ""
		return
	}
	closing := s.closing
	cancel := func() {
		if !s.closeBusy {
			s.closing, s.closeErr = "", ""
		}
	}
	// The sheet is MODAL (note-qa round 1): the focus moves into it and Tab goes
	// round its own buttons, so no key reaches what is behind the scrim (a pin
	// Tab used to find, that Space then toggled). Its shortcuts are built inside it.
	ui.Box(c).Absolute().Left(0).Top(0).Size(ww, wh).ZIndex(100).Background(k.Scrim).Key("close-scrim").Modal().OnClick(cancel).Children(func() {
		if c.Shortcut(0, ui.KeyEscape) {
			cancel()
		}
		// The sheet fits the window: 680 on a desk, the window less a margin on a
		// phone (a fixed 680 ran off both edges of a 400-wide phone), and the
		// consequence's extra wrapped lines make it taller.
		pw := min(float32(680), ww-24)
		inner := pw - 30
		line := float32(12.5 * 1.5)
		h := float32(152) + (max(1, textLines(c, Sans, p.consequence, 12.5, 400, inner))-1)*line
		if s.closeErr != "" {
			h += 8 + textLines(c, Sans, s.closeErr, 12.5, 400, inner)*line
		}
		panel := ui.Column(c).Absolute().Left((ww-pw)/2).Top((wh-h)/2).Width(pw).Padding(14).Gap(10).
			Background(k.Card).Radius(k.R(12)).Border(1, k.Hair2).InsetShadow(3, 0, 0, 0, k.Spine()).
			Shadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).Shadow(0, 10, 28, 0, k.shadow(k.Shadow))
		k.Panel(panel, "sheet").Key("close-panel").Label(p.title).
			OnClick(func() {}).Children(func() {
			ui.Row(c).Height(25).Gap(8).AlignItems(ui.Center).Padding(0, 1).Children(func() {
				ui.Text(c, "✕").FontSize(14).FontWeight(600).TextColor(k.Ink)
				ui.Text(c, p.title).Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).NoWrap()
			})
			ui.Text(c, p.subject).Font(Mono).FontSize(13).FontWeight(600).TextColor(k.Ink).Wrap().Width(inner) // whole: it is what is about to go
			ui.Text(c, p.consequence).Font(Sans).FontSize(12.5).LineHeight(1.5).TextColor(k.Ink).Wrap().Width(inner)
			if s.closeErr != "" {
				ui.Text(c, s.closeErr).Font(Sans).FontSize(12.5).TextColor(k.Wait).Wrap().Width(inner)
			}
			ui.Row(c).Width(inner).Height(27).Gap(8).Justify(ui.End).Margin(4, 0, 0, 0).Children(func() {
				button := func(label string, primary bool, do func()) {
					bg, fg, border := k.Card, k.Ink, k.Rule
					if primary {
						bg, fg, border = k.Ink, k.Paper, k.Ink
					}
					// Drawn 27 high, with the sheet's space over and under them: under a finger each
					// takes its press into that (hit_slop.go).
					sl := hitSlop(c, fingerFloor, 27, 0, 9)
					tapFeelIn(slopRound(c.Key("close-"+label), sl).Focusable().Label(label).OnClick(do), k.Ink, k.R(6), sl).Children(func() {
						slopFace(ui.Box(c).Height(27).Padding(0, 10).Radius(k.R(6)).Background(bg).Border(1, border).AlignItems(ui.Center).Justify(ui.Center).
							Opacity(map[bool]float32{true: 0.6, false: 1}[s.closeBusy])).Children(func() {
							ui.Text(c, Caps(label)).Font(Mono).FontSize(9.5).LetterSpacing(0.76).TextColor(fg).NoWrap()
						})
					})
				}
				button("Cancel", false, cancel)
				button(p.confirm, true, func() { s.removeAgent(closing) })
			})
		})
	})
}

// removeAgent closes the agent's card for good (DELETE /api/nodes/:id).
// The feed then drops it; until it does, the sheet stays, busy.
func (s *Store) removeAgent(id string) {
	if s.closeBusy || s.src == nil {
		return
	}
	s.closeBusy, s.closeErr = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		err := s.src.RemoveNode(ctx, id)
		s.update(func() {
			s.closeBusy = false
			if err != nil {
				s.closeErr = "Could not close it: " + err.Error()
				return
			}
			s.closing, s.card, s.focus = "", "", ""
			if s.item == id {
				s.openItem("")
			}
			s.dropAgent(id)
		})
	}()
}

// dropAgent takes a closed agent off this machine's snapshot at once; the
// feed's next workspace event says the same.
func (s *Store) dropAgent(id string) {
	m := s.localMachine()
	if m == nil || m.Snapshot == nil {
		return
	}
	for w := range m.Snapshot.Workspaces {
		ws := &m.Snapshot.Workspaces[w]
		out := ws.Agents[:0]
		for _, a := range ws.Agents {
			if a.ID != id {
				out = append(out, a)
			}
		}
		ws.Agents = out
		ws.Counts.Agents = len(out)
	}
}
