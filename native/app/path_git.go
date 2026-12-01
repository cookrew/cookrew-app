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

// gitChip is GitChip.tsx (styles.css · .cr-git): the branch pill with the
// fork, an amber dot for uncommitted changes, and ▲ahead ▼behind in mono.
// onCream is the directory manager's ink-on-cream pill; the card's is dark.
func gitChip(c *ui.Context, k Ink, git *source.GitInfo, onCream ...bool) {
	if git == nil || !git.IsRepo || git.Error != "" {
		return
	}
	cream := len(onCream) > 0 && onCream[0]
	ui.Row(c).Gap(5).AlignItems(ui.Center).Shrink(1).MinWidth(0).Children(func() {
		if git.Branch != "" {
			fg, bg := ui.RGB(185, 230, 168), ui.RGB(36, 51, 31)
			size, icon, h, padX := float32(9.5), float32(10), float32(17), float32(7)
			if cream {
				fg, bg = k.InkSoft, k.Paper2
				size, icon, h, padX = 9, 9, 16, 6 // 5 in, on its 1px edge (the CSS's 1.5 at ×1)
			}
			pill := ui.Row(c).Height(h).Padding(0, padX).Gap(3).Radius(5).Background(bg).AlignItems(ui.Center).MaxWidth(140).Shrink(1).MinWidth(0).
				Label(git.Branch)
			if cream {
				pill.InsetShadow(0, 0, 0, 1, k.Hair2)
			}
			pill.Children(func() {
				ui.Box(c).Size(icon, icon).Opacity(.85).Shrink(0).Children(func() { CrGlyph(c, "fork", fg, icon) })
				ui.Text(c, git.Branch).Font(Mono).FontSize(size).FontWeight(600).TextColor(fg).SingleLine().Shrink(1).MinWidth(0)
			})
		}
		if git.Dirty {
			d, fill := float32(7), k.Gold
			if cream {
				d, fill = 6, k.SealText
			}
			ui.Box(c).Size(d, d).Radius(d/2).Background(fill).InsetShadow(0, 0, 0, 1, k.Ink).Shrink(0).Label("Uncommitted changes")
		}
		if git.Ahead > 0 || git.Behind > 0 {
			size := float32(9)
			if cream {
				size = 8.5
			}
			ui.Row(c).Height(12).Gap(4).AlignItems(ui.Center).Shrink(0).Children(func() {
				count := func(n int, col ui.Color, up bool) {
					ui.Row(c).Gap(2).AlignItems(ui.Center).Children(func() {
						// The ::before triangle: 6 across, 5 high.
						ui.Box(c).Size(6, 5).Draw(func(p *ui.Painter, b ui.Rect) {
							var path ui.Path
							if up {
								path.MoveTo(b.X, b.Y+5).LineTo(b.X+3, b.Y).LineTo(b.X+6, b.Y+5).Close()
							} else {
								path.MoveTo(b.X, b.Y).LineTo(b.X+6, b.Y).LineTo(b.X+3, b.Y+5).Close()
							}
							p.FillPath(&path, col)
						})
						ui.Text(c, fmt.Sprint(n)).Font(Mono).FontSize(size).FontWeight(600).TextColor(col).NoWrap()
					})
				}
				if git.Ahead > 0 {
					count(git.Ahead, ui.RGB(107, 190, 88), true)
				}
				if git.Behind > 0 {
					count(git.Behind, ui.RGB(224, 151, 90), false)
				}
			})
		}
	})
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
