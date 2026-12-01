package app

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// StrayPanes.tsx · StrayRows: RUNNING WITHOUT A CARD, under BOARD's head and
// over the facets, searching or not. A pane this app can prove it started
// gets RECOVER and END (one tap, as the renderer); the rest say why they are
// left running and offer nothing that could hit someone else's process.

// boardStrayHint is strayEndHint.
func boardStrayHint(p source.StrayPane) string {
	if p.Proved {
		return ""
	}
	return "Nothing proves this app started it, so it is left running."
}

// boardStrays draws the section w wide (the panel's inner width) and reports its height.
func (s *Store) boardStrays(c *ui.Context, k Ink, b *boardPanel, w float32) float32 {
	if len(b.strays) == 0 {
		return 0
	}
	// .stray-panes: 8/12 in, rows 6 apart, the rule under it.
	h := float32(8 + 14 + 8 + 1)
	ui.Column(c).Width(w).Padding(8, 12, 8, 12).Gap(6).BorderWidth(0, 0, 1, 0).BorderColor(k.Rule).Key("board-strays").Children(func() {
		ui.Text(c, Caps("Running without a card")).Font(Sans).FontSize(11).LetterSpacing(.44).TextColor(k.Ink).Opacity(.7).Height(14).NoWrap()
		for _, pane := range b.strays {
			h += 6 + 34
			name := pane.Name
			if name == "" {
				name = pane.Session
			}
			where := boardStrayHint(pane)
			if pane.Proved {
				where = strings.Join(slices.DeleteFunc([]string{pane.WorkspaceName, pane.Cwd}, func(v string) bool { return v == "" }), " · ")
			}
			ui.Row(c).Width(w - 24).Height(34).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Column(c).Grow(1).Basis(0).MinWidth(0).Children(func() {
					ui.Text(c, name).Font(Sans).FontSize(16).TextColor(k.Ink).Height(20).SingleLine()
					ui.Text(c, where).Font(Sans).FontSize(11).TextColor(k.Ink).Opacity(.7).Height(14).SingleLine()
				})
				if pane.Proved {
					p7Button(c, k, "RECOVER", false, false, func() { s.recoverStray(b, pane) }).Label("Recover " + name)
					p7Button(c, k, "END", false, b.ending == pane.Session, func() { s.endStray(b, pane) }).Label("End " + name)
				}
			})
		}
	})
	return h
}

// readStrays is StrayPanes' refresh: the list read again after an end or a recover.
func (s *Store) readStrays(b *boardPanel) {
	src, ok := s.src.(source.Strays)
	if !ok || s.ctx == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 8*time.Second)
		defer cancel()
		panes, err := src.StrayPanes(ctx)
		s.update(func() {
			if s.board == b && err == nil {
				b.strays = panes
			}
		})
	}()
}

// recoverStray is StrayPanes' recover: the agent's card back, then the list again.
func (s *Store) recoverStray(b *boardPanel, pane source.StrayPane) {
	if pane.TerminalID == "" {
		return
	}
	name := pane.Name
	if name == "" {
		name = pane.Session
	}
	s.recoverBoardAgent(b, boardRow{id: pane.TerminalID, name: name})
	s.readStrays(b)
}

func (s *Store) endStray(b *boardPanel, pane source.StrayPane) {
	src, ok := s.src.(source.Strays)
	if !ok || !pane.Proved || b.ending != "" {
		return
	}
	b.ending, b.message = pane.Session, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		result, err := src.EndStrayPane(ctx, pane.Session)
		s.update(func() {
			if s.board != b {
				return
			}
			b.ending = ""
			switch {
			case err != nil:
				b.message = err.Error()
			case !result.OK:
				b.message = result.Error
				if b.message == "" {
					name := pane.Name
					if name == "" {
						name = pane.Session
					}
					b.message = name + " did not stop"
				}
			default:
				b.strays = slices.DeleteFunc(b.strays, func(p source.StrayPane) bool { return p.Session == pane.Session })
			}
			s.readStrays(b)
		})
	}()
}
