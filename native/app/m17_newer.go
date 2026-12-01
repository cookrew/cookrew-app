package app

import (
	"regexp"
	"time"

	"github.com/egoist/mygo/ui"
)

// M17 · console/NewerBuild.tsx and console/console-version.ts: ONE LINE WHEN A
// NEWER CONSOLE IS OUT, at the top of the page, out of the thumb's way. The
// page asks the host which build is served (/version.json) when it is opened
// and now and then after; a build that is not this page's says so. The new
// build loads when the button is pressed and at no other time: the page does
// not reload under its person.

// m17NewerMs is how often the page asks again (console-version.ts · the
// visibility check, on a page that is never hidden).
const m17NewerMs = 60 * time.Second

var m17BuildRe = regexp.MustCompile(`^[0-9a-f]{12}$`)

// m17BuildValid is console-version.ts · BUILD.
func m17BuildValid(build string) bool { return m17BuildRe.MatchString(build) }

// m17NewerWords is NewerBuildView: the line and its button, when there is one.
func m17NewerWords(newer, updating bool) (text, button string, ok bool) {
	if !newer {
		return "", "", false
	}
	if updating {
		return "Updating…", "", true
	}
	return "A newer console is ready.", "Update", true
}

// m17OwnBuildOf is console-version.ts · browserVersionWatch: a page's build is
// taken only when it is a build (the meta the host writes), else unknown.
func m17OwnBuildOf(raw string) string {
	if !m17BuildValid(raw) {
		return ""
	}
	return raw
}

// m17NewerSeen is what a read of /version.json says: a build out there that is
// not this page's. No build of its own, or none served: nothing to say.
func m17NewerSeen(own, served string) bool {
	if own == "" || !m17BuildValid(served) {
		return false
	}
	return served != own
}

type m17Newer struct {
	own      string
	newer    bool
	updating bool
	asked    bool
	at       time.Time
}

// m17NewerCheck asks the host which build it serves, at most every m17NewerMs.
func (a *ConsoleApp) m17NewerCheck() {
	v := &a.newer
	if _, ok := m17NewerSource(); !ok {
		return
	}
	if v.asked && time.Since(v.at) < m17NewerMs {
		return
	}
	v.asked, v.at = true, time.Now()
	if v.own == "" {
		v.own = m17OwnBuildOf(m17OwnBuild())
	}
	if v.own == "" {
		return // a page with no build of its own asks nothing
	}
	own := v.own
	go func() {
		served := m17ServedBuild()
		if served == "" {
			return
		}
		a.update(func() {
			if m17NewerSeen(own, served) {
				a.newer.newer = true
			}
		})
	}()
}

// m17NewerView draws the line at the top of the console, when there is one.
func (a *ConsoleApp) m17NewerView(c *ui.Context) {
	text, button, ok := m17NewerWords(a.newer.newer, a.newer.updating)
	if !ok {
		return
	}
	k := InkOf("", skinNight("", true, c.Theme().Dark))
	// console.css · .cd-newer: one line over whatever is on screen, the page's paper with an ink
	// line round it (--sumi-line is no colour of the palette: currentColor); the button as tall
	// as the console's other controls, outlined in the same ink.
	ui.Row(c).Absolute().Top(10).Left(0).Right(0).Justify(ui.Center).ZIndex(2000).PassThrough().Children(func() {
		ui.Row(c).Padding(4, 4, 4, 14).Gap(10).AlignItems(ui.Center).Radius(999).Background(k.Paper).
			Border(1, k.Ink).Key("cd-newer").Label(text).Children(func() {
			ui.Text(c, text).Font(Sans).FontSize(13).TextColor(k.Ink).NoWrap()
			if button == "" {
				return
			}
			ui.Box(c).Height(40).Padding(4, 14).Radius(999).Border(1, k.Ink).AlignItems(ui.Center).Justify(ui.Center).
				Key("cd-newer-go").Label(button).Children(func() {
				ui.Text(c, button).Font(Sans).FontSize(13).TextColor(k.Ink).NoWrap()
			}).OnClick(func() { a.m17NewerUpdate() })
		})
	})
}

// m17NewerUpdate is the button: no worker holds this page, so the host answers
// the load and the page loads again (console-version.ts · update).
func (a *ConsoleApp) m17NewerUpdate() {
	if a.newer.updating {
		return
	}
	a.newer.updating = true
	a.update(func() {})
	go m17ReloadPage()
}
