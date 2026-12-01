package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// forkDirsBlock is TeamForkPicker.tsx · .tf-dirs: the forked workspace's
// directories (★ primary), git worktree or in place, and adding one.
func (s *Store) forkDirsBlock(c *ui.Context, k Ink, f *teamFork, inner float32) {
	ui.Column(c).FillWidth().Gap(6).Padding(8).Border(1, k.Hair2).Radius(3).Children(func() {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			sheetLabel(c, k, tsw(forkTSX, "FORK DIRECTORIES"))
			ui.Spacer(c)
			ui.Row(c).Gap(6).AlignItems(ui.Center).Label("Create a git worktree per repo dir").OnClick(func() { f.worktree = !f.worktree }).Children(func() {
				ui.Text(c, map[bool]string{true: "☑", false: "☐"}[f.worktree]).Font(Mono).FontSize(13).TextColor(k.Ink)
				ui.Text(c, tsw(forkTSX, "GIT WORKTREE")).Font(Mono).FontSize(10).TextColor(k.Ink)
			})
		})
		ui.Row(c).FillWidth().Gap(6).Wrap().Children(func() {
			for i, dir := range f.forkDirs {
				ui.Row(c).Height(26).Padding(0, 6).Gap(5).AlignItems(ui.Center).Radius(3).Border(1, k.Rule).
					Background(map[bool]ui.Color{true: k.GoldSoft, false: k.Paper}[i == 0]).Key("fork-dir-" + dir).Children(func() {
					star := ui.Text(c, map[bool]string{true: "★", false: "☆"}[i == 0]).Font(Mono).FontSize(12).TextColor(k.Ink).
						Label(map[bool]string{true: "Primary", false: "Set as primary"}[i == 0])
					if i > 0 {
						star.OnClick(func() { f.setPrimary(dir) })
					}
					ui.Text(c, dirLabel(dir)).Font(Mono).FontSize(11).TextColor(k.Ink).SingleLine()
					if len(f.forkDirs) > 1 {
						ui.Box(c).Size(14, 14).Label("Remove from fork").OnClick(func() { f.removeDir(dir) }).Children(func() {
							CrGlyph(c, "close", k.Muted, 10)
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
				in := sheetInput(c, k, "fork-dir-draft", "Fork directory", placeholder, &f.dirDraft).Grow(1).MinWidth(0)
				if in.Submitted() {
					f.addDir(f.dirDraft)
				}
				workspaceSheetButton(c, k, tsw(forkTSX, "ADD"), false, jsTrim(f.dirDraft) == "", func() { f.addDir(f.dirDraft) })
			}
		})
		note := tsw(forkTSX, "Agents fork in place — no worktree created.")
		if f.worktree {
			note = tsw(forkTSX, "Repo dirs fork to a new git worktree + branch; non-repos copy in place.")
		}
		sheetLine(c, k, note, inner-16, k.Muted)
	})
}
