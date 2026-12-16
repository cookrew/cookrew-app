package app

import (
	"encoding/base64"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// useLayers draws whatever of the remote desk stands over the window, in the
// renderer's order (App.tsx: SourcePicker … RemoteHostBanner, UnlockSheet,
// UnlockGrantSheet, UnlockGrantPrompt; a panel's question over all).
func (s *Store) useLayers(c *ui.Context, k Ink, ww, wh float32) {
	if s.use.picker != nil {
		s.sourcePickerView(c, k, ww, wh)
	}
	s.remoteHostBanner(c, k, ww)
	if s.use.unlock != nil {
		s.unlockSheetView(c, k, ww, wh)
	}
	if s.use.grant != nil {
		s.grantSheetView(c, k, ww, wh)
	}
	if ask := s.promptAsk(); ask != nil {
		s.grantPromptView(c, k, ww, wh, *ask)
	}
	if s.use.confirm != nil {
		s.useConfirmView(c, k, ww, wh)
	}
	s.p3KeyLayer(c, k, ww, wh)
}

// sourcePickerView is SourcePicker over SourceSheet.
func (s *Store) sourcePickerView(c *ui.Context, k Ink, ww, wh float32) {
	p := s.use.picker
	placing := p.busy && p.tab == "phone"
	// Unlock and its set-up stand over the picker: Escape is theirs while they are up.
	modal := s.use.unlock != nil || s.use.grant != nil || s.use.confirm != nil
	props := sourceSheetProps{Load: p.load, Tab: p.tab, Replacing: p.card != "", PhoneScreen: p.phone || p.tab == "phone", Error: p.err,
		RemoteDesktop: p.remoteDesktop, Where: s.useWhere(), Reach: s.useReach(), ActNote: p.acts.note, Now: nowMs()}
	s.p3SourceSheet(c, k, ww, wh, p, props, placing || modal, func() {
		if !placing {
			s.closeSourcePicker()
		}
	})
}

// thumb decodes a tile's picture once (a data: URL, as main captures it).
func (p *pickerState) thumb(id, url string) ui.ImageSource {
	if img, ok := p.thumbs[id+url]; ok {
		return img
	}
	if p.thumbs == nil {
		p.thumbs = map[string]ui.ImageSource{}
	}
	var img ui.ImageSource
	if prefix, data, ok := strings.Cut(url, ","); ok && strings.HasPrefix(prefix, "data:image/") && strings.HasSuffix(prefix, ";base64") {
		if b, err := base64.StdEncoding.DecodeString(data); err == nil {
			img, _ = ui.DecodeImage(b)
		}
	}
	p.thumbs[id+url] = img
	return img
}

// unlockSheetView is UnlockSheet in its dialog (UnlockDialog: Escape does nothing while busy).
func (s *Store) unlockSheetView(c *ui.Context, k Ink, ww, wh float32) {
	u := s.use.unlock
	// "Set up from here" where this page can (cookrew().unlockGrantAsk).
	_, canGrant := s.src.(source.UnlockGrants)
	props := u.props(canGrant)
	rpDialog(c, k, ww, wh, 310, "Unlock this Mac", props.Busy, func() { s.closeUnlockSheet(false) }, func(w float32) {
		s.rpLines(c, k, w, unlockSheetLines(props), lineHooks{
			act: func(id string) {
				switch id {
				case "close":
					s.closeUnlockSheet(false)
				case "set-up":
					done := u.done
					s.closeUnlockSheet(false)
					s.openGrantSheet(done)
				case "use-link":
					s.unlockUseCode(u)
				case "unlock":
					s.unlockNow(u)
				case "forget":
					s.unlockForget(u)
				case "trust-new":
					s.unlockTrustNew(u)
				case "remember":
					u.remember = !u.remember
				}
			},
			disabled: func(id string) bool {
				switch id {
				case "unlock":
					return props.Busy || (!props.Saved && u.password == "")
				case "use-link":
					return strings.TrimSpace(u.pasted) == ""
				case "forget", "close":
					return props.Busy && !props.NeedsCode
				}
				return false
			},
			checked: func() bool { return u.remember },
			field: func(role string, w float32) {
				field := func(key, label string, value *string, password bool) {
					in := rpInput(c, k, key, label, value, w)
					if password {
						in.Password().AutoFocus().OnSubmit(func() { s.unlockNow(u) })
					}
					in.Disabled(props.Busy)
				}
				switch role {
				case "field:password":
					field("unlock-password", "Mac password", &u.password, true)
				case "field:link":
					field("unlock-pairing-link", "Pairing link", &u.pasted, false)
				}
			},
		})
	})
}

// grantSheetView is UnlockGrantSheet.
func (s *Store) grantSheetView(c *ui.Context, k Ink, ww, wh float32) {
	g := s.use.grant
	rpDialog(c, k, ww, wh, 311, "Set up unlock", false, s.closeGrantSheet, func(w float32) {
		s.rpLines(c, k, w, grantSheetLines(g.phase), lineHooks{act: func(id string) {
			switch id {
			case "retry":
				s.startGrantSheet(g)
			case "close":
				s.closeGrantSheet()
			}
		}})
	})
}

// grantPromptView is UnlockGrantPrompt: another device asks to unlock this Mac.
func (s *Store) grantPromptView(c *ui.Context, k Ink, ww, wh float32, ask grantPending) {
	p := &s.use.prompt
	rpDialog(c, k, ww, wh, 312, "Allow a device to unlock this Mac", p.busy, func() { s.putGrantAway(ask) }, func(w float32) {
		s.rpLines(c, k, w, grantPromptLines(ask, p.err), lineHooks{
			act: func(id string) {
				switch id {
				case "allow", "deny":
					s.decideGrant(ask, id == "allow")
				case "later":
					s.putGrantAway(ask)
				}
			},
			disabled: func(string) bool { return p.busy },
		})
	})
}

// remoteKeyBar is RemoteKeyBar: the phone's input box over its keyboard, for a
// page it only sees as a picture. Its buttons never take the focus.
type keyBarActs struct{ paste, copy, all, hide func() }

func remoteKeyBar(c *ui.Context, k Ink, w float32, composition, typed, mode string, note *string, acts keyBarActs) {
	ls := keyBarLines(composition, typed, mode, note)
	// styles.css · .remote-keybar: a dark band (rgba(20,17,10,.92)) across the
	// window, a white .18 hairline on top, 6/8 inside, 6 apart.
	ui.Row(c).Width(w).Height(47).Padding(6, 8).Gap(6).AlignItems(ui.Center).Background(ui.RGBA(20, 17, 10, .92)).
		BorderWidth(1, 0, 0, 0).BorderColor(ui.RGBA(255, 255, 255, .18)).Clip().Label("remote keybar").Children(func() {
		// .remote-keybar-text: 16 in white .55; composing, white and underlined.
		t := ui.Text(c, ls[0].Text).Font(Sans).FontSize(16).TextColor(ui.RGBA(255, 255, 255, .55)).SingleLine().Grow(1).MinWidth(0)
		if composition != "" {
			t.TextColor(ui.RGB(255, 255, 255)).Underline()
		}
		do := map[string]func(){"paste": acts.paste, "copy": acts.copy, "all": acts.all, "hide": acts.hide}
		titles := map[string]string{"paste": "Paste from this phone into the page", "copy": "Copy what is selected on the page", "all": "Select all in the page’s field", "hide": "Hide the keyboard"}
		for _, l := range ls[1:] {
			fn := do[l.Act]
			// .remote-keybar-btn: 44 at least, 34 tall, a white .35 ring, 8 round, Chromium's Arial 14.
			tapFeel(ui.Box(c).Height(34).MinWidth(44).Padding(0, 10).Radius(k.R(8)).Background(ui.RGBA(255, 255, 255, .08)).Border(1, ui.RGBA(255, 255, 255, .35)).
				Shrink(0).AlignItems(ui.Center).Justify(ui.Center).Label(titles[l.Act]).OnClick(func() {
				if fn != nil {
					fn()
				}
			}), k.Ink, k.R(8)).Children(func() { ui.Text(c, l.Text).Font(spArial).FontSize(14).TextColor(ui.RGB(255, 255, 255)).NoWrap() })
		}
	})
}
