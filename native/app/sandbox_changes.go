package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// CHANGES FROM A SANDBOX, REVIEWED (SandboxChangesPanel.tsx): the files with
// + and −, the diff as plain text, Apply and Close. What is applied is what
// main holds for this review id, never anything this window sends back.

func (s *Store) shareChangesView(c *ui.Context, k Ink, w, h float32, sh *sandboxShare, ch *shareChanges) {
	closeIt := func() { sh.review = nil }
	if c.Shortcut(0, ui.KeyEscape) {
		closeIt()
		return
	}
	p3WsFrame(c, k, w, h, 760, "Changes from "+ch.device.Name, closeIt, func(inner float32) {
		p3WsHead(c, k, "CHANGES FROM "+jsUpperCase(ch.device.Name), inner)
		switch ch.state {
		case "loading":
			p3WsSay(c, k, "Asking the sandbox…", "quiet", inner)
		case "refused":
			p3WsSay(c, k, ch.why, "refused", inner)
		case "ready":
			changesBody(c, k, *ch.review, inner, h)
		}
		if ch.result != nil {
			tone := ""
			if !ch.result.OK {
				tone = "refused"
			}
			p3WsSay(c, k, shareApplyWords(*ch.result), tone, inner)
			if !ch.result.OK && len(ch.result.Conflicts) > 0 {
				ui.Column(c).FillWidth().Gap(2).Children(func() {
					for _, file := range ch.result.Conflicts {
						ui.Text(c, file).Font(k.mono()).FontSize(11).TextColor(k.Ink).Wrap().Width(inner)
					}
				})
			}
		}
		// .cr-ws-new-foot: a grid of auto 1fr — CLOSE, then APPLY across the rest.
		ui.Row(c).FillWidth().Gap(6).Children(func() {
			p3WsButton(c, k, shareCopy["close"], false, closeIt)
			label := "APPLY"
			if ch.applying {
				label = "APPLYING…"
			}
			done := ch.result != nil && ch.result.OK
			p3WsCreate(c, k, label, ch.state != "ready" || ch.applying || done, func() { s.applyShareChanges(sh, ch) }).Grow(1)
		})
	})
}

// changesBody is ChangesBody: the file list (at most 140 tall) and the diff (46% of the window).
func changesBody(c *ui.Context, k Ink, r shareReview, inner, h float32) {
	if r.BaseChanged {
		p3WsSay(c, k, changesBaseChanged, "quiet", inner)
	}
	ui.Scroll(c).Width(inner).MaxHeight(140).Children(func() {
		ui.Column(c).Width(inner).Gap(6).Children(func() {
			for _, f := range r.Files {
				ui.Row(c).FillWidth().Height(14).Gap(8).Key("file-" + f.Path).Children(func() {
					ui.Text(c, f.Path).Font(k.mono()).FontSize(11).LineHeight(1.25).TextColor(k.Ink).Wrap().Grow(1).MinWidth(0).Width(inner - 96)
					ui.Text(c, shareCount(f.Adds, "+")).Font(k.mono()).FontSize(11).LineHeight(1.25).TextColor(ui.Hex("#2e7d32"))
					ui.Text(c, shareCount(f.Dels, "−")).Font(k.mono()).FontSize(11).LineHeight(1.25).TextColor(ui.Hex("#b3261e"))
				})
			}
		})
	})
	// .cr-share-diff: a <pre>, whose last newline draws no line.
	ui.Scroll(c).Width(inner).MaxHeight(h*.46).Background(k.Paper).Border(1, k.Hair2).Radius(k.R(3)).Children(func() {
		ui.Text(c, strings.TrimSuffix(r.Text, "\n")).Font(k.mono()).FontSize(11).LineHeight(1.45).TextColor(k.Ink).Padding(8).NoWrap()
	})
	if r.Cut {
		p3WsSay(c, k, changesCut, "quiet", inner)
	}
}
