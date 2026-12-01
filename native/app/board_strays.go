package app

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func (s *Store) boardStrays(c *ui.Context, k Ink, b *boardPanel) {
	if len(b.strays) == 0 {
		return
	}
	ui.Text(c, "Running without a card").Font(Mono).FontSize(11).TextColor(k.Muted)
	for _, pane := range b.strays {
		name := pane.Name
		if name == "" {
			name = pane.Session
		}
		boardLine(c, k, name, strings.TrimSpace(pane.WorkspaceName+" "+pane.Cwd), nil)
		ui.Row(c).Gap(5).Children(func() {
			if pane.TerminalID != "" {
				wallButton(c, k, "Recover "+name, false, func() { s.recoverBoardAgent(b, boardRow{id: pane.TerminalID, name: name}) })
			}
			if pane.Proved && b.ending == "" {
				if b.confirmStray == pane.Session {
					wallButton(c, k, "End "+name+"?", true, func() { s.endStray(b, pane) })
					wallButton(c, k, "Cancel", false, func() { b.confirmStray = "" })
				} else {
					wallButton(c, k, "End "+name, false, func() { b.confirmStray = pane.Session })
				}
			}
		})
	}
}

func (s *Store) endStray(b *boardPanel, pane source.StrayPane) {
	src, ok := s.src.(source.Strays)
	if !ok || !pane.Proved || b.ending != "" || b.confirmStray != pane.Session {
		return
	}
	b.ending, b.confirmStray, b.message = pane.Session, "", ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		result, err := src.EndStrayPane(ctx, pane.Session)
		s.update(func() {
			if s.board != b {
				return
			}
			b.ending = ""
			if err != nil {
				b.message = err.Error()
				return
			}
			if !result.OK {
				b.message = result.Error
				if b.message == "" {
					b.message = "The pane did not stop"
				}
				return
			}
			b.strays = slices.DeleteFunc(b.strays, func(p source.StrayPane) bool { return p.Session == pane.Session })
		})
	}()
}
