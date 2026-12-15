package app

import (
	"context"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	mygo "github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// A FILE ARTIFACT (src/main/file-artifacts.ts; owner 12-10: 「把apk这种安装文件也做成artifacts」):
// a browser card whose one tab is a file in the machine's store, `file` set. It is
// bytes, not a page: no web view and no cast is opened for it. Wherever its page
// would stand — the canvas, the full view, the pinned rail — it shows its face: the
// file's glyph, name, size and hash, and what this device can do with it. On the
// machine that holds it: Open, Show, Save to Downloads. Anywhere else: Get it, which
// fetches its bytes once (the artifact sheet) to Save, Open or Share.

// isFileCard is whether a card is a file artifact.
func isFileCard(card *Card) bool { return card != nil && card.Kind == "browser" && card.File != nil }

// localFileOf is the path of a file card's bytes on this disk, "" when its address names none.
func localFileOf(card *Card) string {
	if !isFileCard(card) {
		return ""
	}
	u, err := url.Parse(activeBrowserTab(*card).URL)
	if err != nil || u.Scheme != "file" || (u.Host != "" && u.Host != "localhost") {
		return ""
	}
	return u.Path
}

// fileSizeWords is a size as a person reads it: 812 B, 4.2 MB, 1.3 GB.
func fileSizeWords(n float64) string {
	const unit = 1024.0
	if n < unit {
		return fmt.Sprintf("%.0f B", n)
	}
	for i, suffix := range []string{"KB", "MB", "GB", "TB"} {
		v := n / pow(unit, i+1)
		if v < unit || i == 3 {
			if v < 10 {
				return fmt.Sprintf("%.1f %s", v, suffix)
			}
			return fmt.Sprintf("%.0f %s", v, suffix)
		}
	}
	return ""
}

func pow(b float64, e int) float64 {
	out := 1.0
	for range e {
		out *= b
	}
	return out
}

// shortHash is a sha256 as the face shows it: its head and its tail.
func shortHash(h string) string {
	if len(h) < 16 {
		return h
	}
	return h[:8] + "…" + h[len(h)-6:]
}

// fileHere is whether this device holds the store the card's bytes are in: the
// desktop, whose daemon is its own (no artifact route to fetch them through).
func (s *Store) fileHere() bool {
	_, remote := s.src.(source.Artifacts)
	return !remote
}

// fileFace draws a file card w×h.
func (s *Store) fileFace(c *ui.Context, k Ink, card *Card, w, h float32) {
	f := card.File
	id, name := card.ID, f.Name
	local := ""
	if s.fileHere() {
		local = localFileOf(card)
	}
	ui.Box(c.Key("file-face-"+id)).Size(w, h).Radius(k.R(10)).Background(k.Paper2).Clip().Label("File " + name).Children(func() {
		ui.Column(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).Padding(12).Gap(6).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Box(c).Size(36, 36).Children(func() { At(k.CrGlyph(c, "attach", k.Ink, 22), 7, 7) })
			ui.Text(c, name).Font(Mono).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine().MaxWidth(w - 24).TextAlign(ui.Center)
			ui.Text(c, fileSizeWords(f.Size)+" · sha256 "+shortHash(f.Hash)).Font(Mono).FontSize(10).TextColor(k.Muted).SingleLine().MaxWidth(w - 24)
			if h < 120 {
				return
			}
			ui.Row(c).Gap(6).Margin(6, 0, 0, 0).Children(func() {
				// Turned to its face from its content (file_view.go · filePill): back to it.
				if s.fileFaceOn[id] {
					fileButton(c, k, "file-view-"+id, "View", func() { s.setFileFace(id, false) })
				}
				if local == "" {
					fileButton(c, k, "file-get-"+id, "Get it", func() { s.openArtifact(id, name) })
				} else {
					fileButton(c, k, "file-open-"+id, "Open", func() { go mygo.Shell.OpenPath(local) })
					fileButton(c, k, "file-show-"+id, "Show", func() { go mygo.Shell.ShowItemInFolder(local) })
					fileButton(c, k, "file-save-"+id, "Save", func() { go saveToDownloads(local, name) })
				}
				// To another machine of the account, sealed (file_send.go).
				if _, ok := s.src.(source.FileSending); ok {
					fileButton(c, k, "file-send-"+id, "Send…", func() { s.openFileSend(id) })
				}
			})
			s.fileSendRow(c, k, id, w)
		})
	})
}

// fileButton is a face's small pill.
func fileButton(c *ui.Context, k Ink, key, label string, click func()) {
	b := ui.Box(c.Key(key)).Height(26).Padding(0, 10).Radius(k.R(6)).Border(1, k.Rule).Background(k.GoldSoft).
		AlignItems(ui.Center).Justify(ui.Center).Focusable().Label(label).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(11).FontWeight(600).TextColor(k.Ink).NoWrap().PassThrough()
	})
	tapButton(b, k.Ink, k.R(6), false, click)
}

// saveToDownloads copies a stored file to ~/Downloads under its name (a free one: name-2.apk…).
func saveToDownloads(from, name string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	dir := filepath.Join(home, "Downloads")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return copyFile(from, freeFilePath(dir, filepath.Base(name)))
}

// freeFilePath is a path in dir nothing holds yet: name, or name-2, name-3, its extension kept.
func freeFilePath(dir, name string) string {
	ext := filepath.Ext(name)
	stem := name[:len(name)-len(ext)]
	at := filepath.Join(dir, name)
	for n := 2; ; n++ {
		if _, err := os.Stat(at); os.IsNotExist(err) {
			return at
		}
		at = filepath.Join(dir, fmt.Sprintf("%s-%d%s", stem, n, ext))
	}
}

func copyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(to)
		return err
	}
	return out.Close()
}

// onPhone is whether this build runs on a phone, where a file is shared, not saved to a folder.
var onPhone = runtime.GOOS == "android" || runtime.GOOS == "ios"

// keepFetched writes fetched bytes where this device's apps may read them: the
// cache, one folder per hash, under the file's own name (a share sheet and an
// installer read the name).
func keepFetched(hash, name string, data []byte) (string, error) {
	at, _ := fetchedPath(hash, name)
	if err := os.MkdirAll(filepath.Dir(at), 0o755); err != nil {
		return "", err
	}
	return at, os.WriteFile(at, data, 0o644)
}

// shareFile hands a file of this device to the system: a phone's share sheet
// (Files, Drive, a messenger, the package installer through Files), a desk's folder.
func shareFile(path string) error {
	if onPhone {
		return mygo.Share(mygo.ShareOptions{Files: []string{path}})
	}
	mygo.Shell.ShowItemInFolder(path)
	return nil
}

// keepDropped makes file artifacts of files dropped on the artifacts (the pinned
// rail, the bar's artifacts): each kept in the open workspace's store by hash, a
// pinned card made for it, a line saying so.
func (s *Store) keepDropped(paths []string) {
	fa, ok := s.src.(source.FileArtifacts)
	if !ok || len(paths) == 0 {
		return
	}
	ws := s.railWorkspace()
	for _, p := range paths {
		later(s, 10*time.Minute, func(ctx context.Context) (source.FileArtifact, error) { return fa.KeepFile(ctx, ws, p) },
			func(got source.FileArtifact, err error) {
				switch {
				case err != nil:
					s.teamToast("Could not keep " + filepath.Base(p) + ": " + err.Error())
				case got.Existed:
					s.teamToast(got.Name + " is already an artifact here.")
				default:
					s.teamToast("Kept " + got.Name + " (" + fileSizeWords(float64(got.Size)) + ") as an artifact.")
				}
			})
	}
}
