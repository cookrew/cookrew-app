package app

import (
	"context"
	"encoding/json"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"net/url"
	"path/filepath"
	"sync/atomic"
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
	later(s, time.Minute, func(ctx context.Context) (sheetRead, error) {
		r, err := src.ArtifactView(ctx, id)
		return readSheet(r, err, func(r *api.Answer) artifactPayload { return decodeArtifact(r.Header, r.Body, name) }), nil
	}, func(read sheetRead, _ error) { a.show(read) })
}

// sheetRead is what came for a sheet, ready to draw.
type sheetRead struct {
	phase, why string
	payload    artifactPayload
	picture    ui.ImageSource
}

// readSheet reads an answer for a sheet, its picture decoded. It takes no store and is run beside
// the window's thread: a phone's photo takes half a second to decode, and the window stood still for it.
func readSheet(r *api.Answer, err error, decode func(*api.Answer) artifactPayload) sheetRead {
	switch {
	case err != nil:
		return sheetRead{phase: "failed", why: fetchFailed}
	case r.Err() != nil:
		return sheetRead{phase: "failed", why: refusalWords(r, fetchFailed)}
	}
	p := decode(r)
	return sheetRead{phase: "ready", payload: p, picture: sheetPicture(p)}
}

// sheetPicture is the picture of a payload shown as one; nil for any other, and for one that cannot be read.
func sheetPicture(p artifactPayload) ui.ImageSource {
	if showAs(p) != "image" {
		return nil
	}
	if p.Mime == "image/svg+xml" {
		if svg, err := ui.ParseSVG(p.Bytes); err == nil {
			return svg
		}
		return nil
	}
	// Turned as its EXIF says: image.Decode alone leaves a phone's photo on its side.
	if pic, err := ui.DecodeBitmap(p.Bytes); err == nil {
		return pic
	}
	return nil
}

// show puts what was read on the sheet (the window's thread).
func (a *artifactSheet) show(r sheetRead) {
	a.phase, a.why, a.payload, a.picture = r.phase, r.why, r.payload, r.picture
	if r.payload.Kind == "note" && r.payload.Title != "" {
		a.title = r.payload.Title
	}
}

// canSave: a file or a note, where this build has a folder to keep it in (a phone shares instead).
func (a *artifactSheet) canSave() bool {
	return a.phase == "ready" && (a.payload.Kind == "file" || a.payload.Kind == "note") && !onPhone
}

// canShare: a file, on a phone.
func (a *artifactSheet) canShare() bool {
	return a.phase == "ready" && a.payload.Kind == "file" && onPhone
}

// share keeps the bytes in the cache under the file's name and hands them to the share sheet.
func (a *artifactSheet) share() {
	p := a.payload
	go func() {
		if at, err := keepFetched(p.Hash, saveNameOf(p), p.Bytes); err == nil {
			shareFile(at)
		}
	}()
}

// save keeps a copy on this device: ~/Downloads on the desktop, the browser's
// own download in the console (artifact_save_js.go) — the bytes came over FTPS
// or the artifact route, so a file of the far machine lands here (OPEN-IN-BROWSER.md).
func (a *artifactSheet) save() {
	data, mime := a.payload.Bytes, a.payload.Mime
	if a.payload.Kind == "note" {
		data, mime = []byte(a.payload.Markdown), "text/markdown"
	}
	if saveDownload(filepath.Base(saveNameOf(a.payload)), mime, data) == nil {
		a.saved = true
	}
}

// artifactPanel is ArtifactSheetPanel (artifact-sheet.css): a 0.55 ink scrim
// over everything, a panel min(960) × min(900) 16 in from the window's edges
// with a 1.5 rule and 10 round, on a phone the whole screen; its head (‹, the
// title, ×) over a rule, the body, and the foot under a rule. A press on the
// scrim closes it (onClose, not back). body gets the body's size.
func artifactPanel(c *ui.Context, k Ink, w, h float32, title string, onClose, onBack func(), body func(bw, bh float32), foot func()) {
	// Esc steps back where there is a back (FilesSheet: useSheetEscape(filesSheet.back),
	// which closes at the roots), else closes (ArtifactSheet: useSheetEscape(onClose)).
	if c.Shortcut(0, ui.KeyEscape) {
		if onBack != nil {
			onBack()
		} else {
			onClose()
		}
		return
	}
	phone := w <= p6NarrowW
	pw, ph := min(960, w-32), min(900, h-32)
	if phone {
		pw, ph = w, h
	}
	line := p6CSSBorder(c, 1.5)
	headH, footH := 48+line, float32(0)
	if foot != nil {
		footH = 52 + line
	}
	edge := line
	if phone {
		edge = 0
	}
	bw, bh := pw-2*edge, ph-2*edge-headH-footH
	button := func(glyph, label string, click func()) {
		// 32 square in a head 48 high, 10 from what stands beside it: under a finger its press
		// reaches into that (hit_slop.go).
		sl := hitSlop(c, 32, 32, 5, 6)
		tapFeelIn(slopBox(c.Key("artifact-"+label), 32, 32, sl).Label(label).OnClick(click), k.Ink, k.R(6), sl).Children(func() {
			slopFace(ui.Box(c).Size(32, 32).Radius(k.R(6)).Border(line, k.Rule).Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center)).Children(func() {
				ui.Text(c, glyph).Font(Mono).FontSize(18).LineHeight(1).TextColor(k.Ink).Padding(0, 0, 2, 0)
			})
		})
	}
	scrim := ui.Box(c).Absolute().Top(0).Left(0).Size(w, h).ZIndex(110).Background(ui.RGB(20, 17, 12).Alpha(.55)).OnClick(onClose).
		Draw(func(p *ui.Painter, _ ui.Rect) { p6SheetScale.Store(math.Float32bits(p.Scale())) })
	scrim.Children(func() {
		panel := ui.Column(c).Absolute().Left((w-pw)/2).Top((h-ph)/2).Size(pw, ph).Background(k.Paper).Clip().OnClick(func() {}).Label(title)
		if !phone {
			panel.Border(line, k.Rule).Radius(k.R(10))
		}
		panel.Children(func() {
			ui.Row(c).Height(headH).Padding(8, 10, 8, 14).Gap(10).AlignItems(ui.Center).BorderWidth(0, 0, line, 0).BorderColor(k.Rule).Children(func() {
				if onBack != nil {
					button("‹", "Back", onBack)
				}
				room := bw - 14 - 10 - 32 - 10
				if onBack != nil {
					room -= 42
				}
				ui.Text(c, title).Font(Mono).FontSize(14).FontWeight(600).LineHeight(1.2).TextColor(k.Ink).SingleLine().Width(room).Padding(0, 0, 1, 0)
				button("×", "Close", onClose)
			})
			ui.Scroll(c).Size(bw, bh).Children(func() { body(bw, bh) })
			if foot != nil {
				ui.Row(c).Height(footH).Padding(8, 10, 8, 14).Gap(10).AlignItems(ui.Center).BorderWidth(line, 0, 0, 0).BorderColor(k.Rule).Children(foot)
			}
		})
	})
}

// p6SheetScale is the device's pixels per DIP as the last sheet's scrim was drawn (0 before).
var p6SheetScale atomic.Uint32

// p6CSSBorder is a CSS border width on this frame's screen (Chrome floors one
// of a pixel or more to whole device pixels: 1.5 is 1 at ×1). Before a frame
// has drawn, the width as written.
func p6CSSBorder(_ *ui.Context, w float32) float32 {
	sc := math.Float32frombits(p6SheetScale.Load())
	if sc <= 0 || w < 1 {
		return w
	}
	return float32(int(w*sc)) / sc
}

// artifactNote is .cr-artifact-note: 14 px mono at 1.5, centred in the body
// (margin: auto), 46ch at most with its 24 round inside it (border-box).
func artifactNote(c *ui.Context, k Ink, s string, bw, bh float32) {
	ui.Column(c).Size(bw, bh).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, s).Font(Mono).FontSize(14).LineHeight(1.5).TextColor(k.Ink).Wrap().TextAlign(ui.Center).
			Width(min(46*8.4, bw) - 48).Margin(24) // border-box: the 46ch holds its 24 round
	})
}

// artifactButton is .cr-artifact-save / .cr-artifact-link: 36 high, 14 in, a 1.5 rule, 6 round, on amber.
func artifactButton(c *ui.Context, k Ink, label string, click func()) ui.Element {
	b := ui.Box(c).Height(36).Padding(0, 14).Radius(k.R(6)).Border(p6CSSBorder(c, 1.5), k.Rule).Background(k.GoldSoft).
		AlignItems(ui.Center).Justify(ui.Center).Key("artifact-btn-" + label).Label(label).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(13).FontWeight(600).LineHeight(1).TextColor(k.Ink).NoWrap().Padding(0, 0, 2, 0)
	})
	return tapButton(b, k.Ink, k.R(6), false, click)
}

func (s *Store) artifactView(c *ui.Context, k Ink, w, h float32, a *artifactSheet, onClose func()) {
	var foot func()
	if a.canSave() || a.canShare() {
		foot = func() {
			if a.canSave() {
				artifactButton(c, k, tsw(artifactTSX, "Save to this device"), a.save)
			}
			if a.canShare() {
				// A file on a phone is handed on, not saved to a folder: the share sheet reaches
				// Files, Drive, a messenger, and an APK's installer through Files (file_face.go).
				artifactButton(c, k, "Share", a.share)
			}
			if a.saved {
				ui.Text(c, tsw(artifactTSX, "Saved on this device")).Font(Mono).FontSize(12).LineHeight(1.2).TextColor(k.Muted)
			}
		}
	}
	artifactPanel(c, k, w, h, a.title, onClose, a.back, func(bw, bh float32) {
		note := func(s string) { artifactNote(c, k, s, bw, bh) }
		switch a.phase {
		case "loading":
			note(tsw(artifactTSX, "Loading…"))
			return
		case "failed":
			note(a.why)
			return
		}
		p := a.payload
		// A frame's page, on white as the iframe's (.cr-artifact-frame).
		page := func(draw func(inner float32)) {
			ui.Column(c).Width(bw).MinHeight(bh).Padding(16, 20).Background(ui.RGB(255, 255, 255)).Children(func() { draw(bw - 40) })
		}
		switch showAs(p) {
		case "frame":
			switch {
			case p.Kind == "note":
				page(func(inner float32) { SerifNoteMarkdown(c, k, p.Markdown, inner) })
			case p.Mime == "text/markdown":
				page(func(inner float32) { SerifMarkdown(c, k, string(p.Bytes), inner) })
			default: // HTML is not run here; its source is shown.
				page(func(inner float32) {
					ui.Text(c, string(p.Bytes)).Font(Mono).FontSize(11).TextColor(k.InkSoft).Wrap().Width(inner)
				})
			}
		case "image":
			if a.picture == nil {
				note(tsw(artifactTSX, "No picture to show."))
			} else {
				ui.Image(c, a.picture).Size(bw, bh).Fit(ui.Contain).Label(a.title)
			}
		case "pdf", "save-only":
			if p.Kind == "file" {
				// A file artifact says what it is: its name, size and hash, to check against its maker's.
				note(p.Name + "\n" + fileSizeWords(float64(len(p.Bytes))) + " · sha256 " + shortHash(p.Hash) + "\n\n" +
					tsw(artifactTSX, "This kind of file is not shown here. Save it to open it on this device."))
				return
			}
			note(tsw(artifactTSX, "This kind of file is not shown here. Save it to open it on this device."))
		case "link":
			host := p.URL
			if u, err := url.Parse(p.URL); err == nil && u.Host != "" {
				host = u.Host
			}
			link := p.URL
			ui.Column(c).Size(bw, bh).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				artifactButton(c, k, "Open "+host, func() { go mygo.Shell.OpenExternal(link) }).Margin(24)
			})
		case "unavailable":
			note(p.Why)
		}
	}, foot)
}
