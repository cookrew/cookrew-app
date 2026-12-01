package app

import (
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The use/ views, drawn from their lines (use_lines.go): RemotePanel,
// RemoteConfirmView, RemoteHostBanner, the ⋯ menu's switch row, SourceSheet,
// UnlockDialog with UnlockSheet / UnlockGrantSheet, UnlockGrantPrompt and
// RemoteKeyBar. remote.css's look in the board's ink.

type lineHooks struct {
	act      func(id string)
	disabled func(id string) bool
	field    func(role string, w float32) // a line that is an input
	checked  func() bool                  // the "check" line's box
	skip     func(l uline) bool           // lines drawn by the caller (the picker's tiles)
}

func (s *Store) drawLines(c *ui.Context, k Ink, w float32, ls []uline, h lineHooks) {
	for i := 0; i < len(ls); i++ {
		l := ls[i]
		switch l.Role {
		case "button", "primary":
			// A run of buttons is one row of actions (.rp-actions).
			j := i
			ui.Row(c).Width(w).Gap(8).Wrap().Margin(4, 0, 2, 0).Children(func() {
				for ; j < len(ls) && (ls[j].Role == "button" || ls[j].Role == "primary"); j++ {
					b := ls[j]
					off := h.disabled != nil && h.disabled(b.Act)
					frButton(c, k, b.Text, b.Role == "primary", off, func() {
						if h.act != nil {
							h.act(b.Act)
						}
					}).Key("use-btn-" + b.Act + "-" + b.Text)
				}
			})
			i = j - 1
		case "title":
			ui.Text(c, l.Text).Font(Serif).FontSize(18).FontWeight(600).TextColor(k.Ink).Wrap().Width(w)
		case "body", "step":
			ui.Text(c, l.Text).Font(Sans).FontSize(12.5).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Width(w)
		case "note", "label", "said":
			ui.Text(c, l.Text).Font(Sans).FontSize(11.5).LineHeight(1.45).TextColor(k.Muted).Wrap().Width(w)
		case "error":
			ui.Text(c, l.Text).Font(Sans).FontSize(12).LineHeight(1.4).TextColor(k.Seal).Wrap().Width(w).Label("alert: " + l.Text)
		case "words":
			ui.Box(c).Width(w).Padding(8, 10).Radius(6).Background(k.Paper2).Children(func() {
				ui.Text(c, l.Text).Font(Mono).FontSize(14).FontWeight(600).LetterSpacing(.4).TextColor(k.Ink).Wrap().Width(w - 20)
			})
		case "link":
			t := ui.Text(c, l.Text).Font(Sans).FontSize(12).FontWeight(600).TextColor(k.Gold)
			if l.Act != "" && h.act != nil {
				act := l.Act
				t.Label(l.Text).OnClick(func() { h.act(act) })
			}
		case "check":
			ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Label(l.Text).OnClick(func() { h.act(l.Act) }).Children(func() {
				box := ui.Box(c).Size(14, 14).Radius(3).Border(1.5, k.Ink)
				if h.disabled != nil && h.disabled("checked") {
					box.Background(k.Ink)
				}
				ui.Text(c, l.Text).Font(Sans).FontSize(11.5).TextColor(k.InkSoft).Wrap().Width(w - 22)
			})
		case "short":
			// The narrow band's words (.rp-short): the full-width views say the long ones.
		default:
			switch {
			case h.skip != nil && h.skip(l):
			case h.field != nil && strings.HasPrefix(l.Role, "field:"):
				h.field(l.Role, w)
			default:
				ui.Text(c, l.Text).Font(Sans).FontSize(12).TextColor(k.Ink).Wrap().Width(w)
			}
		}
	}
}

// useSheet is a dialog over the window: scrim, card, Esc (unless busy).
func useSheet(c *ui.Context, k Ink, ww, wh, width float32, z int, label string, busy bool, onCancel func(), body func(inner float32)) {
	if !busy && c.Shortcut(0, ui.KeyEscape) {
		onCancel()
		return
	}
	sw := min(width, ww-32)
	ui.Box(c).Absolute().Left(0).Top(0).Size(ww, wh).ZIndex(z).Background(ui.RGB(0, 0, 0).Alpha(.55)).OnClick(func() {
		if !busy {
			onCancel()
		}
	}).Children(func() {
		ui.Column(c).Width(sw).MaxHeight(wh-48).Padding(20, 22).Gap(10).Background(k.Card).Radius(12).Shadow(0, 14, 36, 0, k.Shadow).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Label(label).Children(func() { body(sw - 44) })
	})
}

// remotePanelView is RemotePanel: the state and its next action.
func (s *Store) remotePanelView(c *ui.Context, k Ink, w float32, a *remoteActs, st *source.RemoteState) {
	s.remotePanelIn(c, k, w, a, st, rpDark)
}

// remotePanelIn is RemotePanel in the colours of where it stands: remote.css's
// dark defaults over a cast (UseOverlay), the sheet's ink in the source picker.
func (s *Store) remotePanelIn(c *ui.Context, k Ink, w float32, a *remoteActs, st *source.RemoteState, pal rpPalette) {
	v := remoteView(st, s.useWhere(), nowMs(), s.useReach())
	ui.Column(c).Width(w).AlignItems(ui.Center).Key("rp-panel-" + st.ID).Label("remote state: " + st.ID).Role(ui.RoleStatus).Children(func() {
		s.rpPanel(c, w, panelLines(v, a.note), lineHooks{
			act: func(id string) {
				for _, x := range v.Actions {
					if x.ID == id {
						s.remoteAct(a, x)
					}
				}
			},
			disabled: func(string) bool { return a.busy },
		}, pal)
	})
}

// useConfirmView is RemoteConfirmView over everything.
func (s *Store) useConfirmView(c *ui.Context, k Ink, ww, wh float32) {
	a := s.use.confirm
	if a == nil || a.pending == nil {
		s.use.confirm = nil
		return
	}
	conf := *a.pending.Confirm
	useSheet(c, k, ww, wh, 380, 330, conf.Title, false, func() { s.answerConfirm(a, false) }, func(w float32) {
		s.drawLines(c, k, w, confirmLines(conf), lineHooks{act: func(id string) { s.answerConfirm(a, id == "yes") }})
	})
}

// remoteHostBanner is RemoteHostBanner: who is on this machine, and Stop.
func (s *Store) remoteHostBanner(c *ui.Context, k Ink, ww float32) {
	if s.use.host == nil {
		return
	}
	words := hostWords(*s.use.host, "")
	if words == nil {
		return
	}
	ls := hostBannerLines(words)
	ui.Row(c).Absolute().Top(HeaderH+8).Left(ww/2-220).Width(440).Padding(8, 12).Gap(10).AlignItems(ui.Center).ZIndex(120).
		Background(k.Card).Radius(999).Border(1.5, k.Seal).Shadow(0, 6, 18, 0, k.Shadow).Label("remote host").Children(func() {
		ui.Box(c).Size(8, 8).Radius(4).Background(k.Seal)
		ui.Column(c).Grow(1).MinWidth(0).Children(func() {
			for _, l := range ls {
				switch l.Role {
				case "title":
					ui.Text(c, l.Text).Font(Sans).FontSize(12.5).FontWeight(700).TextColor(k.Ink).SingleLine().Width(330)
				case "note":
					ui.Text(c, l.Text).Font(Sans).FontSize(10.5).TextColor(k.Muted).SingleLine().Width(330)
				}
			}
		})
		frButton(c, k, "Stop", true, false, s.stopRemote)
	})
}

// remoteSwitchRow is RemoteSwitch.tsx · RemoteSwitchRow in the ⋯ menu: the
// machine's own window only. Its facts are remoteAccess's control, read when
// the menu opens (openMore → readRemote); a flip keeps the menu open.
func (s *Store) remoteSwitchRow(c *ui.Context, k Ink) {
	if d, ok := s.desk(); ok && d.Away() {
		return
	}
	r := s.remote
	if r == nil || r.access == nil || !r.access.Control.Available {
		return
	}
	on := r.access.Control.SwitchOn
	// The renderer hangs the switch's meaning on the row's title (hover); there is no hover text here.
	label, _ := switchWords("")
	words := ""
	if on {
		label = "Remote control: on"
		words = strings.Join(r.access.Control.UnlockWords, " ")
	}
	flip := func() { s.flipRemoteSwitch(!on) }
	if words != "" {
		s.moreTall(c, k, "select", moreRow{label: label, note: "Unlock key: " + words, on: on, enabled: !r.busy}, flip)
		return
	}
	s.moreItem(c, k, "select", label, on, !r.busy, flip, nil)
}
