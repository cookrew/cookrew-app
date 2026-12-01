package app

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE COMPUTER'S SHARED FOLDERS (artifact/FilesSheet.tsx, open-files.ts):
// roots, then folders, then a file shown in the artifact sheet; ‹ and Escape
// go back a step, × closes.

const filesTSX = "artifact/FilesSheet.tsx"

var filesUnreachable = tsw("remote-api.ts", "The computer did not answer for its files. It may need a newer Cookrew, or try again in a moment.")

type filesSheet struct {
	at        filesLocation
	phase     string // loading | failed | roots | folder
	why       string
	roots     []fileRoot
	entries   []fileEntry
	truncated bool
	preview   *artifactSheet
	asked     int
}

func (s *Store) openFiles() {
	if _, ok := s.src.(source.Artifacts); !ok {
		return
	}
	s.moreOpen = false
	s.teams.artifact = nil
	s.filesGo(&filesLocation{Kind: "roots"})
}

// filesGo moves the sheet to a location (nil closes it) and reads it.
func (s *Store) filesGo(at *filesLocation) {
	if at == nil {
		s.teams.files = nil
		return
	}
	src := s.src.(source.Artifacts)
	f := s.teams.files
	if f == nil {
		f = &filesSheet{}
		s.teams.files = f
	}
	f.asked++
	asked := f.asked
	f.at, f.phase, f.preview = *at, "loading", nil
	stale := func() bool { return s.teams.files != f || f.asked != asked }
	if at.Kind == "file" {
		name, path := at.Name, strings.Join(append(append([]string{}, at.Folders...), at.Name), "/")
		root := at.Root.Path
		a := &artifactSheet{title: name, phase: "loading", back: func() { s.filesGo(filesBack(&f.at)) }}
		f.preview = a
		later(s, time.Minute, func(ctx context.Context) (*api.Answer, error) { return src.FilesRaw(ctx, root, path) },
			func(r *api.Answer, err error) {
				if stale() {
					return
				}
				if err == nil && r.Err() != nil {
					a.phase, a.payload = "ready", artifactPayload{Kind: "unavailable", Name: name, Why: refusalWords(r, filesUnreachable)}
					return
				}
				a.settle(r, err, func(r *api.Answer) artifactPayload { return filePayload(r.Header, r.Body, "x-cookrew-file", name) })
			})
		return
	}
	read := func(ctx context.Context) (*api.Answer, error) {
		if at.Kind == "roots" {
			return src.FilesRoots(ctx)
		}
		return src.FilesList(ctx, at.Root.Path, strings.Join(at.Folders, "/"))
	}
	kind := at.Kind
	later(s, time.Minute, read, func(r *api.Answer, err error) {
		if stale() {
			return
		}
		f.phase, f.why = "failed", tsw(filesTSX, "The folders could not be loaded from the computer.")
		switch {
		case err != nil:
		case r.Err() != nil:
			f.why = refusalWords(r, filesUnreachable)
		case kind == "roots":
			if roots, err := decodeFilesRoots(r.Body); err == nil {
				f.phase, f.roots = "roots", roots
			}
		default:
			if l, err := decodeFilesListing(r.Body); err == nil {
				f.phase, f.entries, f.truncated = "folder", l.Entries, l.Truncated
			}
		}
	})
}

func (s *Store) filesView(c *ui.Context, k Ink, w, h float32) {
	f := s.teams.files
	closeIt := func() { s.teams.files = nil }
	back := func() { s.filesGo(filesBack(&f.at)) }
	if f.preview != nil {
		s.artifactView(c, k, w, h, f.preview, closeIt)
		return
	}
	var onBack func()
	if f.at.Kind == "folder" {
		onBack = back
	}
	artifactPanel(c, k, w, h, "Files", closeIt, onBack, func(bw, _ float32) {
		inner := bw - 28
		ui.Column(c).Width(bw).Padding(14).Gap(8).Children(func() {
			if f.at.Kind == "folder" {
				s.filesPath(c, k, f)
			}
			note := func(t string) { sheetLine(c, k, t, inner, k.InkSoft) }
			switch f.phase {
			case "loading":
				note(tsw(filesTSX, "Loading…"))
			case "failed":
				note(f.why)
				workspaceSheetButton(c, k, tsw(filesTSX, "Try again"), false, false, func() { at := f.at; s.filesGo(&at) })
			case "roots":
				if len(f.roots) == 0 {
					note(tsw(filesTSX, "This computer has no shared folders."))
				}
				for _, r := range f.roots {
					root := r
					filesRow(c, k, root.Name, "", func() { s.filesGo(&filesLocation{Kind: "folder", Root: &root, Folders: []string{}}) })
				}
			case "folder":
				if len(f.entries) == 0 {
					note(tsw(filesTSX, "This folder is empty."))
				}
				ordered := append([]fileEntry{}, f.entries...)
				sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].Kind == "dir" && ordered[j].Kind != "dir" })
				for _, e := range ordered {
					name, at := e.Name, f.at
					switch e.Kind {
					case "other":
						filesRow(c, k, name, tsw(filesTSX, "Unavailable"), nil)
					case "dir":
						filesRow(c, k, name, tsw(filesTSX, "Folder"), func() {
							s.filesGo(&filesLocation{Kind: "folder", Root: at.Root, Folders: append(append([]string{}, at.Folders...), name)})
						})
					default:
						filesRow(c, k, name, "", func() {
							s.filesGo(&filesLocation{Kind: "file", Root: at.Root, Folders: append([]string{}, at.Folders...), Name: name})
						})
					}
				}
				if f.truncated {
					note(tsw(filesTSX, "Only part of this folder is shown."))
				}
			}
		})
	}, nil)
}

// filesPath is FolderPath: Files › root › folders, every step but the last a way back.
func (s *Store) filesPath(c *ui.Context, k Ink, f *filesSheet) {
	at := f.at
	ui.Row(c).FillWidth().Gap(4).Wrap().Label("Folder path").Children(func() {
		step := func(name string, to *filesLocation) {
			t := ui.Text(c, name).Font(Mono).FontSize(11).TextColor(map[bool]ui.Color{true: k.Ink, false: k.Muted}[to == nil])
			if to != nil {
				t.Label(name).OnClick(func() { s.filesGo(to) })
				ui.Text(c, "›").Font(Mono).FontSize(11).TextColor(k.Muted)
			}
		}
		step("Files", &filesLocation{Kind: "roots"})
		names := append([]string{at.Root.Name}, at.Folders...)
		for depth, name := range names {
			var to *filesLocation
			if depth < len(at.Folders) {
				to = &filesLocation{Kind: "folder", Root: at.Root, Folders: append([]string{}, at.Folders[:depth]...)}
			}
			step(name, to)
		}
	})
}

func filesRow(c *ui.Context, k Ink, name, small string, open func()) {
	row := ui.Row(c).FillWidth().Gap(8).Padding(7, 9).AlignItems(ui.Center).Radius(3).Border(1, k.Hair2).Key("file-" + name).Label(name)
	if open != nil {
		row.OnClick(open)
	} else {
		row.Opacity(.55)
	}
	row.Children(func() {
		ui.Text(c, name).Font(Sans).FontSize(13).TextColor(k.Ink).Grow(1).SingleLine()
		if small != "" {
			ui.Text(c, small).Font(Mono).FontSize(10).TextColor(k.Muted)
		}
	})
}
