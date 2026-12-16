package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"html"
	"io"
	"mime"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A FILE OPENS WHERE IT IS PRESSED (owner 12-15: 「SHELF在手机上支持直接打开，不要这种还要
// 过渡一下的交互…协议层走开发好的ftps」). A file artifact a web view can show (a page, a
// picture, text) shows itself in its card at once, no face with Open/Get it first:
//
//   - on the machine that holds it, its file in the card's web view;
//   - on a phone, its bytes fetched from the machine's FTP door over the sealed
//     link (core/ftps · ftp-tunnel.ts), checked against the card's sha256, kept in
//     the cache, and given to the web view whole (Android's web view opens no
//     file:// of the app's cache).
//
// Anything else (an APK, a model, an archive) keeps its face: what to do with it
// is the system's. The face stays one press away (the file pill over the page).

// fileViewMax is the most a phone fetches to show in a card; bigger files keep their face.
const fileViewMax = 25 << 20

// fileViewKind is how a file shows in its card: "html", "image", "text", or "" (its face).
func fileViewKind(name string) string {
	switch strings.ToLower(strings.TrimPrefix(filepath.Ext(name), ".")) {
	case "html", "htm", "xhtml":
		return "html"
	case "svg", "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif":
		return "image"
	case "txt", "md", "markdown", "json", "log", "csv", "tsv", "yaml", "yml", "toml", "xml", "ini", "conf",
		"go", "ts", "tsx", "js", "mjs", "jsx", "py", "sh", "rs", "java", "kt", "swift", "c", "h", "cpp", "css", "sql", "diff", "patch":
		return "text"
	}
	return ""
}

// fileFetch is one phone fetch of a file to show: loading, then a page or why not.
type fileFetch struct {
	phase string // "loading", "ready", "failed"
	page  string
	why   string
}

// fileView draws a file card w×h: its content where it can show it, else its face.
func (s *Store) fileView(c *ui.Context, k Ink, card *Card, w, h float32) {
	f := card.File
	kind := fileViewKind(f.Name)
	if kind == "" || s.Native == nil || f.Size > fileViewMax || s.fileFaceOn[card.ID] {
		s.fileFace(c, k, card, w, h)
		return
	}
	over := func() { s.filePill(c, k, card.ID, w) }
	if s.fileHere() {
		local := localFileOf(card)
		if local == "" {
			s.fileFace(c, k, card, w, h)
			return
		}
		u := url.URL{Scheme: "file", Path: local}
		if !s.Native.Show(c, NativeCard{ID: card.ID, URL: u.String()}, w, h, k.R(10), s.nativeHeld, over) {
			nativeLoading(c, k, w, h)
		}
		return
	}
	got := s.fetchToShow(card)
	switch got.phase {
	case "ready":
		// Its name is its hash: the same bytes are never loaded twice into one view.
		nc := NativeCard{ID: card.ID, URL: "about:blank#" + f.Hash, HTML: got.page}
		if !s.Native.Show(c, nc, w, h, k.R(10), s.nativeHeld, over) {
			nativeLoading(c, k, w, h)
		}
	case "failed":
		ui.Box(c).Size(w, h).Children(func() {
			s.fileFace(c, k, card, w, h)
			nativeFailedLine(c, k, got.why, w, h)
		})
	default:
		ui.Box(c).Size(w, h).Radius(k.R(10)).Background(k.Paper2).Clip().Label("Opening " + f.Name).Children(func() {
			ui.Column(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).Gap(6).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Box(c).Size(36, 36).Children(func() { At(k.CrGlyph(c, "attach", k.Muted, 22), 7, 7) })
				ui.Text(c, f.Name).Font(Mono).FontSize(12).FontWeight(600).TextColor(k.Ink).SingleLine().MaxWidth(w - 24)
				ui.Text(c, Caps("opening · "+fileSizeWords(f.Size))).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
			})
		})
	}
}

// filePill is the corner press over a shown file that turns its card to its face (Save, Send…, Share).
func (s *Store) filePill(c *ui.Context, k Ink, id string, w float32) {
	_ = w
	tapFeel(ui.Box(c.Key("file-pill-"+id)).Absolute().Top(8).Right(8).Size(28, 28).Radius(k.R(14)).Background(k.Paper2).Border(1, k.Rule).
		AlignItems(ui.Center).Justify(ui.Center).ZIndex(3).Focusable().Label("File actions").OnClick(func() { s.setFileFace(id, true) }), k.Ink, k.R(14)).Children(func() {
		At(k.CrGlyph(c, "attach", k.Ink, 14), 7, 7)
	})
}

// setFileFace shows a file card's face (on) or its content again, in a new map.
func (s *Store) setFileFace(id string, on bool) {
	next := make(map[string]bool, len(s.fileFaceOn)+1)
	for key, v := range s.fileFaceOn {
		next[key] = v
	}
	if on {
		next[id] = true
	} else {
		delete(next, id)
	}
	s.fileFaceOn = next
}

// fetchToShow is a phone's fetch of a file card's bytes, started on its first sight.
func (s *Store) fetchToShow(card *Card) *fileFetch {
	f := card.File
	if got := s.fileFetches[f.Hash]; got != nil {
		return got
	}
	got := &fileFetch{phase: "loading"}
	s.keepFetch(f.Hash, got)
	fetcher, ok := s.src.(source.FileFetching)
	if !ok {
		got.phase, got.why = "failed", "This device cannot fetch files from that machine."
		return got
	}
	ws, name, hash, kind := s.railWorkspace(), f.Name, f.Hash, fileViewKind(f.Name)
	later(s, 10*time.Minute, func(ctx context.Context) (string, error) {
		data, err := fileBytes(ctx, fetcher, ws, name, hash)
		if err != nil {
			return "", err
		}
		return filePage(kind, name, data), nil
	}, func(page string, err error) {
		if err != nil {
			// Its face shows, with why, and its Get it (the artifact route) still works.
			s.keepFetch(hash, &fileFetch{phase: "failed", why: "Could not open " + name + ": " + err.Error()})
			return
		}
		got.phase, got.page = "ready", page
	})
	return got
}

// keepFetch notes a fetch by hash, in a new map (the old one may be read elsewhere this frame).
func (s *Store) keepFetch(hash string, f *fileFetch) {
	next := make(map[string]*fileFetch, len(s.fileFetches)+1)
	for key, v := range s.fileFetches {
		next[key] = v
	}
	next[hash] = f
	s.fileFetches = next
}

// errWrongBytes is a fetch whose bytes are not the card's (another file of the same name now).
var errWrongBytes = errors.New("the machine has other bytes under that name now")

// fileBytes is a file's bytes: from this device's cache when it holds them,
// else fetched over FTPS and kept there (shareFile, the face, read them).
func fileBytes(ctx context.Context, fetcher source.FileFetching, ws, name, hash string) ([]byte, error) {
	if at, err := fetchedPath(hash, name); err == nil {
		if data, err := os.ReadFile(at); err == nil && sha256Hex(data) == hash {
			return data, nil
		}
	}
	var buf bytes.Buffer
	if err := fetcher.FetchFile(ctx, ws, name, io.Writer(&buf)); err != nil {
		return nil, err
	}
	data := buf.Bytes()
	if hash != "" && sha256Hex(data) != hash {
		return nil, errWrongBytes
	}
	_, _ = keepFetched(hash, name, data)
	return data, nil
}

// fetchedPath is where keepFetched keeps a file's bytes.
func fetchedPath(hash, name string) (string, error) {
	dir, err := os.UserCacheDir()
	if err != nil {
		dir = os.TempDir()
	}
	return filepath.Join(dir, "cookrew-files", filepath.Base(hash), filepath.Base(name)), nil
}

// filePage is a file as a page the web view loads whole: a page as it is, a
// picture or text set in one.
func filePage(kind, name string, data []byte) string {
	const head = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
	switch kind {
	case "html":
		return string(data)
	case "image":
		mt := mime.TypeByExtension(strings.ToLower(filepath.Ext(name)))
		if mt == "" {
			mt = "application/octet-stream"
		}
		return head + `<title>` + html.EscapeString(name) + `</title><style>html,body{margin:0;height:100%;background:#1b1916}` +
			`img{display:block;width:100%;height:100%;object-fit:contain}</style><img alt="` + html.EscapeString(name) +
			`" src="data:` + mt + `;base64,` + base64.StdEncoding.EncodeToString(data) + `">`
	default:
		return head + `<title>` + html.EscapeString(name) + `</title><style>body{margin:0;background:#fbf8f1;color:#211d17}` +
			`pre{margin:0;padding:12px;white-space:pre-wrap;word-break:break-word;font:13px/1.45 ui-monospace,Menlo,monospace}</style><pre>` +
			html.EscapeString(string(data)) + `</pre>`
	}
}
