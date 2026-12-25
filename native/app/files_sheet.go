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
		later(s, time.Minute, func(ctx context.Context) (sheetRead, error) {
			r, err := src.FilesRaw(ctx, root, path)
			if err == nil && r.Err() != nil {
				return sheetRead{phase: "ready", payload: artifactPayload{Kind: "unavailable", Name: name, Why: refusalWords(r, filesUnreachable)}}, nil
			}
			return readSheet(r, err, func(r *api.Answer) artifactPayload { return filePayload(r.Header, r.Body, "x-cookrew-file", name) }), nil
		}, func(read sheetRead, _ error) {
			if !stale() {
				a.show(read)
			}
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
	artifactPanel(c, k, w, h, "Files", closeIt, onBack, func(bw, bh float32) {
		// .cr-files-browser: one column of 14 px mono; a note sits centred in what the path leaves.
		ui.Column(c).Width(bw).MinHeight(bh).Children(func() {
			rest := bh
			if f.at.Kind == "folder" {
				s.filesPath(c, k, f, bw)
				rest -= 45
			}
			note := func(t string) { artifactNote(c, k, t, bw, rest) }
			switch f.phase {
			case "loading":
				note(tsw(filesTSX, "Loading…"))
			case "failed":
				// The note holds its words (a p, 14 above and under) and Try again (.cr-artifact-save).
				nw := min(46*8.4, bw)
				ui.Column(c).Size(bw, rest).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
					ui.Column(c).Width(nw).Padding(24).AlignItems(ui.Center).Children(func() {
						ui.Text(c, f.why).Font(Mono).FontSize(14).LineHeight(1.5).TextColor(k.Ink).Wrap().TextAlign(ui.Center).
							Width(nw-48).Margin(14, 0, 14, 0)
						artifactButton(c, k, tsw(filesTSX, "Try again"), func() { at := f.at; s.filesGo(&at) })
					})
				})
			case "roots":
				if len(f.roots) == 0 {
					note(tsw(filesTSX, "This computer has no shared folders."))
				}
				for _, r := range f.roots {
					root := r
					filesRow(c, k, bw, root.Name, "", func() { s.filesGo(&filesLocation{Kind: "folder", Root: &root, Folders: []string{}}) })
				}
			case "folder":
				if len(f.entries) == 0 {
					note(tsw(filesTSX, "This folder is empty."))
					return
				}
				ordered := append([]fileEntry{}, f.entries...)
				sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].Kind == "dir" && ordered[j].Kind != "dir" })
				for _, e := range ordered {
					name, at := e.Name, f.at
					switch e.Kind {
					case "other":
						filesRow(c, k, bw, name, tsw(filesTSX, "Unavailable"), nil)
					case "dir":
						filesRow(c, k, bw, name, tsw(filesTSX, "Folder"), func() {
							s.filesGo(&filesLocation{Kind: "folder", Root: at.Root, Folders: append(append([]string{}, at.Folders...), name)})
						})
					default:
						filesRow(c, k, bw, name, "", func() {
							s.filesGo(&filesLocation{Kind: "file", Root: at.Root, Folders: append([]string{}, at.Folders...), Name: name})
						})
					}
				}
				if f.truncated {
					// .cr-files-message: 12 14 round, muted.
					ui.Text(c, tsw(filesTSX, "Only part of this folder is shown.")).Font(Mono).FontSize(14).LineHeight(1.4).TextColor(k.Muted).
						Wrap().Width(bw-28).Margin(12, 14, 12, 14)
				}
			}
		})
	}, nil)
}

// filesPath is FolderPath (.cr-files-path): Files / root / folders in a 44 row
// 2 14 round over a rule, every step but the last an underlined way back.
func (s *Store) filesPath(c *ui.Context, k Ink, f *filesSheet, bw float32) {
	at := f.at
	ui.Row(c).Width(bw).MinHeight(45).Padding(2, 14, 2, 14).Gap(8).Wrap().AlignItems(ui.Center).
		BorderWidth(0, 0, 1, 0).BorderColor(k.Rule).Label("Folder path").Children(func() {
		part := func(first bool, name string, to *filesLocation) {
			if !first {
				ui.Text(c, "/").Font(Mono).FontSize(14).LineHeight(1.4).TextColor(k.Muted).Padding(0, 0, 1, 0)
			}
			if to == nil {
				ui.Text(c, name).Font(Mono).FontSize(14).LineHeight(1.4).TextColor(k.Ink).Padding(0, 0, 1, 0)
				return
			}
			tapFeel(ui.Box(c).MinHeight(40).Justify(ui.Center).Key("files-path-"+name).Label(name).OnClick(func() { s.filesGo(to) }), k.Ink, 0).Children(func() {
				ui.Text(c, name).Font(Mono).FontSize(14).LineHeight(1.4).TextColor(k.Ink).Underline().Padding(0, 0, 1, 0)
			})
		}
		part(true, "Files", &filesLocation{Kind: "roots"})
		names := append([]string{at.Root.Name}, at.Folders...)
		for depth, name := range names {
			var to *filesLocation
			if depth < len(at.Folders) {
				to = &filesLocation{Kind: "folder", Root: at.Root, Folders: append([]string{}, at.Folders[:depth]...)}
			}
			part(false, name, to)
		}
	})
}

// filesRow is one .cr-files-entry over its rule: 44 at least, 10 14 round,
// the name left and its small word (11.67, muted) right; a press-able one
// lights amber under the pointer. One with nothing to open is not a button.
func filesRow(c *ui.Context, k Ink, bw float32, name, small string, open func()) {
	nameW := bw - 28
	if small != "" {
		nameW -= 12 + float32(len([]rune(small)))*7
	}
	row := ui.Row(c).Width(bw).MinHeight(45).Padding(10, 14).Gap(12).AlignItems(ui.Center).Justify(ui.SpaceBetween).
		BorderWidth(0, 0, 1, 0).BorderColor(k.Rule).Key("file-" + name)
	if open != nil {
		tapFeel(row.Label(name).OnClick(open), k.Ink, 0)
		if row.Hovered() {
			row.Background(k.GoldSoft)
		}
	}
	row.Children(func() {
		ui.Text(c, name).Font(Mono).FontSize(14).LineHeight(1.4).TextColor(k.Ink).Wrap().Width(nameW).Padding(0, 0, 1, 0)
		if small != "" {
			ui.Text(c, small).Font(Mono).FontSize(14*5/6.0).LineHeight(1.4).TextColor(k.Muted).NoWrap().Padding(0, 0, 1, 0)
		}
	})
}
