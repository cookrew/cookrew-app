package app

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	mygo "github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// AN ARTIFACT, SHOWN ON THIS DEVICE (artifact/ArtifactSheet.tsx): the console
// asks the computer for it once and draws it itself. Whatever an agent wrote
// never runs: a note or a markdown file is drawn as markdown, a picture as a
// picture; HTML, PDFs and the rest are kept to Save.

const artifactTSX = "artifact/ArtifactSheet.tsx"

type artifactSheet struct {
	title   string
	phase   string // loading | failed | ready
	why     string
	payload artifactPayload
	picture ui.ImageSource
	saved   bool
	back    func() // a Files preview goes back to its folder
}

var fetchFailed = tsw(artifactTSX, "This could not be fetched from the computer. Try again in a moment.")

// refusalWords is what a refused read says: its own why/error, else otherwise.
func refusalWords(a *api.Answer, otherwise string) string {
	var body struct{ Why, Error string }
	json.Unmarshal(a.Body, &body)
	if body.Why != "" {
		return body.Why
	}
	if body.Error != "" {
		return body.Error
	}
	return otherwise
}

func (s *Store) openArtifact(id, name string) {
	src, ok := s.src.(source.Artifacts)
	if !ok {
		return
	}
	s.teams.files = nil
	a := &artifactSheet{title: name, phase: "loading"}
	s.teams.artifact = a
	later(s, time.Minute, func(ctx context.Context) (*api.Answer, error) { return src.ArtifactView(ctx, id) },
		func(r *api.Answer, err error) {
			a.settle(r, err, func(r *api.Answer) artifactPayload { return decodeArtifact(r.Header, r.Body, name) })
		})
}

func (a *artifactSheet) settle(r *api.Answer, err error, decode func(*api.Answer) artifactPayload) {
	switch {
	case err != nil:
		a.phase, a.why = "failed", fetchFailed
	case r.Err() != nil:
		a.phase, a.why = "failed", refusalWords(r, fetchFailed)
	default:
		a.phase, a.payload = "ready", decode(r)
		if a.payload.Kind == "note" && a.payload.Title != "" {
			a.title = a.payload.Title
		}
		if showAs(a.payload) == "image" {
			if a.payload.Mime == "image/svg+xml" {
				if svg, err := ui.ParseSVG(a.payload.Bytes); err == nil {
					a.picture = svg
				}
			} else if img, _, err := image.Decode(bytes.NewReader(a.payload.Bytes)); err == nil {
				a.picture = ui.NewBitmap(img)
			}
		}
	}
}

// canSave: a file or a note, where this build has a file system to keep it in.
func (a *artifactSheet) canSave() bool {
	return a.phase == "ready" && (a.payload.Kind == "file" || a.payload.Kind == "note") && runtime.GOOS != "js"
}

// save keeps a copy in ~/Downloads (the console's Cache Storage has no native twin).
func (a *artifactSheet) save() {
	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	data := a.payload.Bytes
	if a.payload.Kind == "note" {
		data = []byte(a.payload.Markdown)
	}
	if os.WriteFile(filepath.Join(home, "Downloads", filepath.Base(saveNameOf(a.payload))), data, 0o644) == nil {
		a.saved = true
	}
}

// artifactPanel is ArtifactSheetPanel: ‹ back, the title, ×; the body; a footer.
func artifactPanel(c *ui.Context, k Ink, w, h float32, title string, onClose, onBack func(), body func(inner float32), foot func()) {
	sheetShell(c, k, w, h, 720, title, func() {
		if onBack != nil {
			onBack()
		} else {
			onClose()
		}
	}, func(inner float32) {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			if onBack != nil {
				ui.Text(c, "‹").Font(Sans).FontSize(18).TextColor(k.Ink).Label("Back").OnClick(onBack)
			}
			ui.Text(c, title).Font(Sans).FontSize(14).FontWeight(600).TextColor(k.Ink).Grow(1).SingleLine()
			ui.Text(c, "×").Font(Sans).FontSize(18).TextColor(k.Ink).Label("Close").OnClick(onClose)
		})
		ui.Scroll(c).FillWidth().MaxHeight(h - 160).Children(func() {
			ui.Column(c).FillWidth().Gap(8).Children(func() { body(inner) })
		})
		if foot != nil {
			ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(foot)
		}
	})
}

func (s *Store) artifactView(c *ui.Context, k Ink, w, h float32, a *artifactSheet, onClose func()) {
	var foot func()
	if a.canSave() {
		foot = func() {
			workspaceSheetButton(c, k, tsw(artifactTSX, "Save to this device"), true, false, a.save)
			if a.saved {
				ui.Text(c, tsw(artifactTSX, "Saved on this device")).Font(Sans).FontSize(12).TextColor(k.Moss)
			}
		}
	}
	artifactPanel(c, k, w, h, a.title, onClose, a.back, func(inner float32) {
		note := func(s string) { sheetLine(c, k, s, inner, k.InkSoft) }
		switch a.phase {
		case "loading":
			note(tsw(artifactTSX, "Loading…"))
			return
		case "failed":
			note(a.why)
			return
		}
		p := a.payload
		switch showAs(p) {
		case "frame":
			switch {
			case p.Kind == "note":
				NoteMarkdown(c, k, p.Markdown, inner)
			case p.Mime == "text/markdown":
				Markdown(c, k, string(p.Bytes), inner)
			default: // HTML is not run here; its source is shown.
				ui.Text(c, string(p.Bytes)).Font(Mono).FontSize(11).TextColor(k.InkSoft).Wrap().Width(inner)
			}
		case "image":
			if a.picture == nil {
				note(tsw(artifactTSX, "No picture to show."))
			} else {
				ui.Image(c, a.picture).Width(inner).Height(h - 220).Fit(ui.Contain).Label(a.title)
			}
		case "pdf", "save-only":
			note(tsw(artifactTSX, "This kind of file is not shown here. Save it to open it on this device."))
		case "link":
			host := p.URL
			if u, err := url.Parse(p.URL); err == nil && u.Host != "" {
				host = u.Host
			}
			link := p.URL
			ui.Text(c, "Open "+host).Font(Sans).FontSize(13).Underline().TextColor(k.Ink).Label("Open " + host).OnClick(func() { go mygo.Shell.OpenExternal(link) })
		case "unavailable":
			note(p.Why)
		}
	}, foot)
}
