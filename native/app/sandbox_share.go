package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// SHARE INTO SANDBOX… on a workspace of the wall (sandbox-share/SandboxShareSheet.tsx)
// and its review, CHANGES FROM … (SandboxChangesPanel.tsx). The desktop's
// window only (share-client.ts · shareApiOf): the wall offers it where the
// source is a SandboxShare.

type sandboxShare struct {
	workspaceID, name string
	devices           []sandboxDevice
	devicesState      string // loading, failed, ready
	records           []shareRecord
	task              string
	busy              string
	saidDevice        string
	saidText          string
	saidBad           bool
	asking            string
	review            *shareChanges
}

type shareChanges struct {
	device   sandboxDevice
	state    string // loading, refused, ready
	why      string
	review   *shareReview
	applying bool
	result   *shareApplied
}

func (s *Store) shareSource() (source.SandboxShare, bool) {
	sh, ok := s.src.(source.SandboxShare)
	return sh, ok
}

// openSandboxShare opens the sheet for a workspace of the wall.
func (s *Store) openSandboxShare(id, name string) {
	src, ok := s.shareSource()
	if !ok {
		return
	}
	sh := &sandboxShare{workspaceID: id, name: name, devicesState: "loading"}
	s.m13.share = sh
	later(s, 30*time.Second, s.src.AccountMachines, func(raw json.RawMessage, err error) {
		var a accountAnswer
		if err != nil || json.Unmarshal(raw, &a) != nil || !a.OK {
			sh.devicesState = "failed"
			return
		}
		sh.devices, sh.devicesState = sandboxDevicesOf(a.Machines), "ready"
	})
	s.readShareRecords(src, sh)
}

func (s *Store) readShareRecords(src source.SandboxShare, sh *sandboxShare) {
	id := sh.workspaceID
	later(s, 15*time.Second, func(ctx context.Context) (json.RawMessage, error) { return src.SandboxShareList(ctx, id) },
		func(raw json.RawMessage, err error) {
			var rows []shareRecord
			if err != nil || json.Unmarshal(raw, &rows) != nil {
				rows = nil
			}
			sh.records = rows
		})
}

func (s *Store) startShare(sh *sandboxShare, d sandboxDevice, replace bool) {
	src, ok := s.shareSource()
	if !ok || sh.busy != "" {
		return
	}
	sh.busy, sh.saidDevice, sh.saidText, sh.asking = d.ID, "", "", ""
	options := shareOptions(sh.task, replace)
	id := sh.workspaceID
	later(s, 5*time.Minute, func(ctx context.Context) (json.RawMessage, error) {
		return src.SandboxShareStart(ctx, id, d.ID, options)
	},
		func(raw json.RawMessage, err error) {
			sh.busy = ""
			if err != nil {
				sh.saidDevice, sh.saidText, sh.saidBad = d.ID, shareCopy["failed"], true
				return
			}
			text, bad, exists, ok := shareStartOf(raw)
			sh.saidDevice, sh.saidText, sh.saidBad = d.ID, text, bad
			if exists {
				sh.asking = d.ID
			}
			if ok {
				s.readShareRecords(src, sh)
			}
		})
}

func (s *Store) openShareChanges(sh *sandboxShare, d sandboxDevice) {
	src, ok := s.shareSource()
	if !ok {
		return
	}
	ch := &shareChanges{device: d, state: "loading"}
	sh.review = ch
	id := sh.workspaceID
	later(s, 2*time.Minute, func(ctx context.Context) (json.RawMessage, error) { return src.SandboxSharePatch(ctx, id, d.ID) },
		func(raw json.RawMessage, err error) {
			if err != nil {
				ch.state, ch.why = "refused", shareCopy["failed"]
				return
			}
			if r, why := shareReviewOf(raw); r != nil {
				ch.state, ch.review = "ready", r
			} else {
				ch.state, ch.why = "refused", why
			}
		})
}

func (s *Store) applyShareChanges(sh *sandboxShare, ch *shareChanges) {
	src, ok := s.shareSource()
	if !ok || ch.state != "ready" || ch.applying {
		return
	}
	ch.applying = true
	id, device, review := sh.workspaceID, ch.device.ID, ch.review.ReviewID
	later(s, 2*time.Minute, func(ctx context.Context) (json.RawMessage, error) {
		return src.SandboxShareApply(ctx, id, device, review)
	},
		func(raw json.RawMessage, err error) {
			ch.applying = false
			r := shareApplied{Why: shareCopy["failed"]}
			if err == nil {
				r = shareApplyOf(raw)
			}
			ch.result = &r
		})
}

// shareSheetFrame is .cr-wsw-sheet .cr-ws-new over the wall.
func shareSheetFrame(c *ui.Context, k Ink, w, h, width float32, label string, closeIt func(), body func(inner float32)) {
	width = min(width, w-32)
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(105).Background(ui.RGB(16, 13, 8).Alpha(.55)).OnClick(closeIt).Children(func() {
		ui.Column(c).Width(width).MaxHeight(h-32).Padding(14).Gap(8).Background(k.Card).Border(2, k.Rule).Radius(4).
			Shadow(4, 4, 0, 0, k.Shadow).Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Label(label).Children(func() {
			body(width - 28)
		})
	})
}

func shareSay(c *ui.Context, k Ink, text, tone string, inner float32) {
	col := k.Ink
	switch tone {
	case "quiet":
		col = k.Muted
	case "refused":
		col = k.Wait
	}
	ui.Text(c, text).Font(Sans).FontSize(12).LineHeight(1.4).TextColor(col).Wrap().Width(inner)
}

func (s *Store) sandboxShareView(c *ui.Context, k Ink, w, h float32) {
	sh := s.m13.share
	if sh.review != nil {
		s.shareChangesView(c, k, w, h, sh, sh.review)
		return
	}
	closeIt := func() { s.m13.share = nil }
	if c.Shortcut(0, ui.KeyEscape) {
		closeIt()
		return
	}
	shareSheetFrame(c, k, w, h, 360, "Share into sandbox", closeIt, func(inner float32) {
		ui.Text(c, shareHead(sh.name)).Font(Mono).FontSize(9).LetterSpacing(1).TextColor(k.Muted).Wrap().Width(inner)
		shareSay(c, k, shareCopy["lede"], "quiet", inner)
		switch {
		case sh.devicesState == "loading":
			shareSay(c, k, shareCopy["loading"], "quiet", inner)
		case sh.devicesState == "failed":
			shareSay(c, k, shareCopy["unreadable"], "refused", inner)
		case len(sh.devices) == 0:
			shareSay(c, k, shareCopy["none"], "", inner)
		default:
			task := shareCopy["task"]
			ui.TextInputBase(c.Key("share-task"), &sh.task).Label(task).Placeholder(task).PlaceholderColor(k.Muted).
				Height(34).Padding(0, 8).Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Rule).Radius(3).FillWidth()
			sh.task = clipUTF16(sh.task, shareTaskMax)
			shared := sharedTo(sh.records)
			ui.Column(c).FillWidth().Gap(6).Children(func() {
				for _, d := range sh.devices {
					s.shareDeviceRow(c, k, sh, d, shared[jsLower(d.ID)], inner)
				}
			})
		}
		ui.Row(c).FillWidth().Justify(ui.End).Children(func() {
			workspaceSheetButton(c, k, shareCopy["close"], false, false, closeIt)
		})
	})
}

func (s *Store) shareDeviceRow(c *ui.Context, k Ink, sh *sandboxShare, d sandboxDevice, shared bool, inner float32) {
	ui.Column(c).FillWidth().Gap(4).Key("share-" + d.ID).Children(func() {
		ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Row(c).Grow(1).MinWidth(0).Gap(0).Children(func() {
				ui.Text(c, d.Name).Font(Sans).FontSize(12).FontWeight(700).TextColor(k.Ink).Wrap().MaxWidth(inner - 170)
				if !d.Online {
					ui.Text(c, " · "+shareCopy["offline"]).Font(Sans).FontSize(11).TextColor(k.Muted)
				}
			})
			label := shareCopy["share"]
			switch {
			case sh.busy == d.ID:
				label = shareCopy["sharing"]
			case sh.asking == d.ID:
				label = shareCopy["replace"]
			case shared:
				label = shareCopy["again"]
			}
			workspaceSheetButton(c, k, label, false, sh.busy != "", func() { s.startShare(sh, d, sh.asking == d.ID) })
			if shared {
				workspaceSheetButton(c, k, shareCopy["changes"], false, sh.busy != "", func() { s.openShareChanges(sh, d) })
			}
		})
		if sh.saidDevice == d.ID && sh.saidText != "" {
			tone := ""
			if sh.saidBad {
				tone = "refused"
			}
			shareSay(c, k, sh.saidText, tone, inner)
		}
	})
}
