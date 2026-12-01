package app

import (
	"context"
	"fmt"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func (s *Store) pathStatus() (word, detail string) {
	switch api.StreamState(s.Link) {
	case api.Live:
		if _, ok := s.src.(*source.Owner); ok {
			return "LOCAL", "Connected to Cookrew on this device."
		}
		return "CONNECTED", "The workspace stream is connected."
	case api.Reconnecting:
		return "RECONNECTING", "The workspace stream is reconnecting."
	case api.Failed:
		return "OFFLINE", "The workspace stream is unavailable."
	default:
		return "CONNECTING", "Waiting for the workspace stream."
	}
}

func (s *Store) pathBadge(c *ui.Context, k Ink) {
	word, _ := s.pathStatus()
	ui.Text(c, word).Font(Mono).FontSize(9).Padding(3, 5).Radius(3).Background(k.Paper2).TextColor(k.Ink)
}

func (s *Store) openConnection() {
	p := s.openDetails("Connection")
	p.body = func(c *ui.Context, k Ink) {
		_, detail := s.pathStatus()
		s.pathBadge(c, k)
		ui.Text(c, detail).Font(Serif).FontSize(14).TextColor(k.Ink).Wrap()
		if s.Err != "" {
			ui.Text(c, s.Err).Font(Mono).FontSize(11).TextColor(k.Wait).Wrap()
		}
	}
}

func gitChip(c *ui.Context, k Ink, git *source.GitInfo) {
	if git == nil || !git.IsRepo || git.Error != "" {
		return
	}
	label := git.Branch
	if label == "" {
		label = "Detached"
	}
	if git.Dirty {
		label += " · Uncommitted"
	}
	if git.Ahead > 0 {
		label += fmt.Sprintf(" ↑%d", git.Ahead)
	}
	if git.Behind > 0 {
		label += fmt.Sprintf(" ↓%d", git.Behind)
	}
	ui.Text(c, label).Font(Mono).FontSize(10).Padding(2, 5).Radius(3).Background(k.Paper2).TextColor(k.Ink).SingleLine()
}

func (s *Store) directoryGit(f *workspaceDirs, dir string) *source.GitInfo {
	if info, found := f.git[dir]; found {
		return info
	}
	src, ok := s.src.(source.GitReader)
	if !ok {
		return nil
	}
	if f.git == nil {
		f.git = map[string]*source.GitInfo{}
	}
	f.git[dir] = nil
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 8*time.Second)
		defer cancel()
		info, err := src.GitInfo(ctx, dir)
		s.update(func() {
			if s.directories == f && err == nil {
				f.git[dir] = info
			}
		})
	}()
	return nil
}
