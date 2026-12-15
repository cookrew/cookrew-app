package app

import (
	"context"
	"strings"

	"github.com/egoist/mygo/ui"
)

// THE CRASH SHEET: after Cookrew quit unexpectedly (found at the next start), or
// the moment its daemon dies, the person sees what was written, may add a line,
// and sends it or not. Nothing is sent without that — unless they chose
// "Always send". ⋯ → Report a problem… opens the same sheet with no crash
// behind it. The desktop backs it with native/core/crash (crash_desktop.go);
// a source without one (the console, a phone, a test) has no sheet and no row.

// CrashReports is the crash folder, as the sheet needs it.
type CrashReports interface {
	// Pending is the reports waiting for an answer, oldest first.
	Pending() []CrashItem
	// Preview is exactly what Send would carry, with the person's words.
	Preview(id, words string) string
	// Send posts the report (and the words, as its feedback) to the report server.
	Send(ctx context.Context, id, words string) error
	// Discard forgets a report the person chose not to send.
	Discard(id string)
	// NewUserReport writes a report with no crash behind it: "Report a problem…".
	NewUserReport() (string, error)
	// Mode is the standing answer: "ask", "always" or "never".
	Mode() string
	SetMode(mode string)
	// CanSend says this build names a report server; without one, reports stay on this machine.
	CanSend() bool
	// Release says the release pipeline made this build (a tag or a preview). Only
	// such a build sends; a demo copy's reports stay here (crash issue #141).
	Release() bool
}

// CrashItem is one report, as much as the sheet needs to title it.
type CrashItem struct {
	ID, Kind string
}

type crashAsk struct {
	id, kind string
	manual   bool
	viewing  bool
	preview  string
	shownFor string // the words the preview was made with
	words    string
	mode     string
	sending  bool
	sentAs   string
	err      string
}

const (
	crashBody = "A report of what went wrong was saved on this computer. Sending it helps us fix it. It holds the app version, " +
		"your OS version, the error, the names of the app's last steps (like \"terminal opened\", never what was in them) and the last lines of its log, " +
		"with your home folder, tokens and email addresses taken out. Nothing is sent unless you choose to."
	crashManualBody = "Tell us what went wrong. The app version and your OS version go with it, nothing else from this computer."
	crashNoServer   = "This build has no report server set, so the report stays on this computer."
	crashNotRelease = "This build doesn't send reports (not a release), so the report stays on this computer."
)

func crashTitle(a *crashAsk) string {
	switch {
	case a.manual:
		return "Report a problem"
	case a.kind == "js-rejection":
		return "Cookrew ran into a problem"
	}
	return "Cookrew quit unexpectedly"
}

// CheckCrashes looks in the folder: at the start, and when the daemon has just died.
// Always send: sent in the background, no sheet. Never ask: left where they are.
func (s *Store) CheckCrashes() {
	r := s.Crashes
	if r == nil || s.crashAsk != nil {
		return
	}
	pending := r.Pending()
	if len(pending) == 0 {
		return
	}
	switch r.Mode() {
	case "never":
		return
	case "always":
		if !r.CanSend() {
			return
		}
		go func() {
			ctx := s.ctx
			if ctx == nil {
				ctx = context.Background()
			}
			for _, p := range pending {
				r.Send(ctx, p.ID, "")
			}
		}()
		return
	}
	last := pending[len(pending)-1]
	s.crashAsk = &crashAsk{id: last.ID, kind: last.Kind, mode: "ask"}
}

// openReportProblem is ⋯ → Report a problem….
func (s *Store) openReportProblem() {
	s.moreOpen = false
	if s.Crashes == nil {
		return
	}
	id, err := s.Crashes.NewUserReport()
	a := &crashAsk{id: id, kind: "user-report", manual: true, mode: s.Crashes.Mode()}
	if err != nil {
		a.err = "The report could not be written: " + err.Error()
	}
	s.crashAsk = a
}

func (s *Store) crashAnswered(a *crashAsk) {
	if a.mode != "" && !a.manual {
		s.Crashes.SetMode(a.mode)
	}
}

// crashDontSend forgets this report, and asks about the next one if any.
func (s *Store) crashDontSend() {
	a := s.crashAsk
	if a == nil || a.sending {
		return
	}
	s.crashAnswered(a)
	if a.id != "" {
		s.Crashes.Discard(a.id)
	}
	s.crashAsk = nil
	if !a.manual && a.mode == "ask" {
		s.CheckCrashes()
	}
}

func (s *Store) crashSend() {
	a := s.crashAsk
	if a == nil || a.sending || a.id == "" || !s.Crashes.CanSend() || (a.manual && strings.TrimSpace(a.words) == "") {
		return
	}
	s.crashAnswered(a)
	a.sending, a.err = true, ""
	id, words, r := a.id, a.words, s.Crashes
	s.act(func(ctx context.Context) {
		err := r.Send(ctx, id, words)
		s.update(func() {
			a.sending = false
			if err != nil {
				a.err = "Couldn't send: " + err.Error() + ". The report stays on this computer."
				return
			}
			a.sentAs = id[:min(8, len(id))]
		})
	})
}

func (s *Store) crashClose() {
	a := s.crashAsk
	s.crashAsk = nil
	if a != nil && !a.manual {
		s.CheckCrashes()
	}
}

func (s *Store) crashSheetView(c *ui.Context, k Ink, w, h float32) {
	a := s.crashAsk
	if a.sentAs == "" && c.Shortcut(0, ui.KeyEscape) {
		s.crashDontSend()
		return
	}
	closeIt := s.crashDontSend
	if a.sentAs != "" {
		closeIt = s.crashClose
	}
	accountSheetFrame(c, k, w, h, 480, crashTitle(a), func() {
		ui.Text(c, crashTitle(a)).Font(Sans).FontSize(16).FontWeight(600).TextColor(k.Ink)
	}, func(inner float32) {
		if a.sentAs != "" {
			accountHint(c, k, "Sent — tracked as "+a.sentAs+". Thank you.", "good", inner)
			watchFoot(c, func() { acctBtn(c, k, "Close", "primary", false, s.crashClose) })
			return
		}
		body := crashBody
		if a.manual {
			body = crashManualBody
		}
		accountText(c, k, body, inner)
		if a.id != "" {
			label := "View report"
			if a.viewing {
				label = "Hide report"
			}
			ui.Row(c).Children(func() {
				acctBtn(c, k, label, "ghost", false, func() { a.viewing = !a.viewing })
			})
			if a.viewing {
				if a.preview == "" || a.shownFor != a.words {
					a.preview, a.shownFor = s.Crashes.Preview(a.id, a.words), a.words
				}
				ui.Scroll(c).Width(inner).MaxHeight(220).Background(k.Paper).Border(1, k.Rule).Radius(k.R(6)).Label("The report").Children(func() {
					ui.Text(c, a.preview).Font(k.mono()).FontSize(10).LineHeight(1.4).TextColor(k.InkSoft).Wrap().Width(inner-20).Padding(8, 10)
				})
			}
		}
		ask := "What were you doing? (optional)"
		if a.manual {
			ask = "What went wrong?"
		}
		p1Sub(c, k, ask)
		imeTextAreaBase(c.Key("crash-words"), &a.words).Label("Report note").Font(k.mono()).FontSize(12).LineHeight(1.45).TextColor(k.Ink).
			Background(k.Paper).Border(1, k.Rule).Radius(k.R(8)).Padding(8, 10).Width(inner).Height(72)
		if !a.manual {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Wrap().Children(func() {
				p1Sub(c, k, "Next time:")
				for _, m := range []struct{ mode, label string }{{"ask", "Ask each time"}, {"always", "Always send"}, {"never", "Never ask"}} {
					tone := "ghost"
					if a.mode == m.mode {
						tone = "primary"
					}
					acctBtn(c, k, m.label, tone, false, func() { a.mode = m.mode })
				}
			})
		}
		if !s.Crashes.CanSend() {
			why := crashNoServer
			if !s.Crashes.Release() {
				why = crashNotRelease
			}
			accountHint(c, k, why, "", inner)
		}
		accountAlert(c, k, a.err, inner)
		watchFoot(c, func() {
			no := "Don't send"
			if a.manual {
				no = "Cancel"
			}
			acctBtn(c, k, no, "ghost", a.sending, s.crashDontSend)
			send := "Send report"
			if a.sending {
				send = "Sending…"
			}
			acctBtn(c, k, send, "primary", a.sending || !s.Crashes.CanSend() || a.id == "" || (a.manual && strings.TrimSpace(a.words) == ""), s.crashSend)
		})
	}, closeIt)
}
