package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// forkDirsBlock is TeamForkPicker.tsx · .tf-dirs: the forked workspace's
// directories (★ primary), git worktree or in place, and adding one.
func (s *Store) forkDirsBlock(c *ui.Context, k Ink, f *teamFork, inner float32) {
	ui.Column(c).FillWidth().Gap(6).Padding(8).Border(1, k.Hair2).Background(k.Paper).Children(func() {
		ui.Row(c).FillWidth().Height(19).Gap(8).AlignItems(ui.Center).Children(func() {
			p3ForkLabel(c, k, tsw(forkTSX, "FORK DIRECTORIES"))
			ui.Spacer(c)
			tapFeel(ui.Row(c).Gap(6).AlignItems(ui.Center).Label("Create a git worktree per repo dir").OnClick(func() { f.worktree = !f.worktree }), k.Ink, 0).Children(func() {
				p3ForkCheck(c, k, f.worktree)
				ui.Text(c, tsw(forkTSX, "GIT WORKTREE")).Font(Mono).FontSize(9).LetterSpacing(.54).TextColor(k.InkSoft)
			})
		})
		ui.Row(c).FillWidth().Gap(6).Wrap().Children(func() {
			for i, dir := range f.forkDirs {
				ui.Row(c).Height(20).Padding(2, 4, 2, 2).Gap(4).AlignItems(ui.Center).Border(1, map[bool]ui.Color{true: k.SealText, false: k.Rule}[i == 0]).
					Background(k.Card).Key("fork-dir-" + dir).Children(func() {
					star := ui.Text(c, map[bool]string{true: "★", false: "☆"}[i == 0]).Font("Arial, Helvetica, sans-serif").FontSize(12).TextColor(k.SealText).Padding(0, 2).
						Label(map[bool]string{true: "Primary", false: "Set as primary"}[i == 0])
					if i > 0 {
						tapFeel(star.OnClick(func() { f.setPrimary(dir) }), k.Ink, 0)
					}
					ui.Text(c, dirLabel(dir)).Font(Mono).FontSize(11).TextColor(k.Ink).SingleLine()
					if len(f.forkDirs) > 1 {
						tapFeel(ui.Box(c).Size(14, 14).Label("Remove from fork").OnClick(func() { f.removeDir(dir) }), k.Ink, 0).Children(func() {
							k.CrGlyph(c, "close", k.Muted, 10)
						})
					}
				})
			}
		})
		ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
			if s.PickWorkspaceFolder != nil {
				workspaceSheetButton(c, k, tsw(forkTSX, "ADD DIR…"), false, false, func() {
					pick := s.PickWorkspaceFolder
					go func() {
						path, err := pick()
						s.update(func() {
							if err == nil && path != "" {
								f.addDir(path)
							}
						})
					}()
				})
			} else {
				placeholder := tsw(forkTSX, "/absolute/path")
				if _, remote := s.src.(*source.Remote); remote {
					placeholder = tsw(forkTSX, "/absolute/path/on/host")
				}
				in := p3ForkInput(c, k, "fork-dir-draft", "Fork directory", placeholder, &f.dirDraft).Grow(1).MinWidth(0)
				if in.Submitted() {
					f.addDir(f.dirDraft)
				}
				p3ForkButton(c, k, tsw(forkTSX, "ADD"), "", false, jsTrim(f.dirDraft) == "", func() { f.addDir(f.dirDraft) })
			}
		})
		note := tsw(forkTSX, "Agents fork in place — no worktree created.")
		if f.worktree {
			note = tsw(forkTSX, "Repo dirs fork to a new git worktree + branch; non-repos copy in place.")
		}
		ui.Text(c, note).Font(Mono).FontSize(10).TextColor(k.Muted).Wrap().Width(inner - 18)
	})
}
