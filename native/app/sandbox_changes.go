package app

import (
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
	shareSheetFrame(c, k, w, h, 760, "Changes from "+ch.device.Name, closeIt, func(inner float32) {
		ui.Text(c, "CHANGES FROM "+jsUpperCase(ch.device.Name)).Font(Mono).FontSize(9).LetterSpacing(1).TextColor(k.Muted).Wrap().Width(inner)
		switch ch.state {
		case "loading":
			shareSay(c, k, "Asking the sandbox…", "quiet", inner)
		case "refused":
			shareSay(c, k, ch.why, "refused", inner)
		case "ready":
			changesBody(c, k, *ch.review, inner, h)
		}
		if ch.result != nil {
			tone := ""
			if !ch.result.OK {
				tone = "refused"
			}
			shareSay(c, k, shareApplyWords(*ch.result), tone, inner)
			if !ch.result.OK && len(ch.result.Conflicts) > 0 {
				ui.Column(c).FillWidth().Gap(2).Children(func() {
					for _, file := range ch.result.Conflicts {
						ui.Text(c, file).Font(Mono).FontSize(11).TextColor(k.Ink).Wrap().Width(inner)
					}
				})
			}
		}
		ui.Row(c).FillWidth().Justify(ui.End).Gap(6).Children(func() {
			workspaceSheetButton(c, k, shareCopy["close"], false, false, closeIt)
			label := "APPLY"
			if ch.applying {
				label = "APPLYING…"
			}
			done := ch.result != nil && ch.result.OK
			workspaceSheetButton(c, k, label, true, ch.state != "ready" || ch.applying || done, func() { s.applyShareChanges(sh, ch) })
		})
	})
}

// changesBody is ChangesBody: the file list (at most 140 tall) and the diff (46% of the window).
func changesBody(c *ui.Context, k Ink, r shareReview, inner, h float32) {
	if r.BaseChanged {
		shareSay(c, k, changesBaseChanged, "quiet", inner)
	}
	ui.Scroll(c).Width(inner).MaxHeight(140).Children(func() {
		ui.Column(c).Width(inner).Gap(6).Children(func() {
			for _, f := range r.Files {
				ui.Row(c).FillWidth().Gap(8).Key("file-" + f.Path).Children(func() {
					ui.Text(c, f.Path).Font(Mono).FontSize(11).TextColor(k.Ink).Wrap().Grow(1).MinWidth(0).Width(inner - 96)
					ui.Text(c, shareCount(f.Adds, "+")).Font(Mono).FontSize(11).TextColor(routeOK)
					ui.Text(c, shareCount(f.Dels, "−")).Font(Mono).FontSize(11).TextColor(routeRose)
				})
			}
		})
	})
	ui.Scroll(c).Width(inner).MaxHeight(h*.46).Background(k.Paper).Border(1.5, k.Rule).Radius(3).Children(func() {
		ui.Text(c, r.Text).Font(Mono).FontSize(11).LineHeight(1.45).TextColor(k.Ink).Padding(8).NoWrap()
	})
	if r.Cut {
		shareSay(c, k, changesCut, "quiet", inner)
	}
}
