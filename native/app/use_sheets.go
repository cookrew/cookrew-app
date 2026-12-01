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
}

// sourcePickerView is SourcePicker over SourceSheet.
func (s *Store) sourcePickerView(c *ui.Context, k Ink, ww, wh float32) {
	p := s.use.picker
	placing := p.busy && p.tab == "phone"
	// Unlock and its set-up stand over the picker: Escape is theirs while they are up.
	modal := s.use.unlock != nil || s.use.grant != nil || s.use.confirm != nil
	props := sourceSheetProps{Load: p.load, Tab: p.tab, Replacing: p.card != "", PhoneScreen: p.phone || p.tab == "phone", Error: p.err,
		RemoteDesktop: p.remoteDesktop, Where: s.useWhere(), Reach: s.useReach(), ActNote: p.acts.note, Now: nowMs()}
	heading := sourceHeading(props)
	useSheet(c, k, ww, wh, 640, 300, heading, placing || modal, func() {
		if !placing {
			s.closeSourcePicker()
		}
	}, func(w float32) {
		ls := sourceSheetLines(props)
		// The panel's lines are its own view (with its own buttons and their busy).
		body := sheetBody(p.load, p.tab)
		if body.Kind == "remote" {
			cut := len(ls) - len(panelLines(remoteView(body.State, props.Where, props.Now, props.Reach), p.acts.note))
			ls = ls[:cut]
		}
		s.drawLines(c, k, w, ls, lineHooks{
			act: func(id string) {
				switch {
				case id == "refresh":
					s.readSources(p)
				case id == "close":
					if !placing {
						s.closeSourcePicker()
					}
				case strings.HasPrefix(id, "tab:"):
					p.tab, p.tabChosen = strings.TrimPrefix(id, "tab:"), true
				}
			},
			// The tiles are drawn as a grid below, not as lines.
			skip: func(l uline) bool { return l.Role == "tile" || l.Role == "noshot" },
		})
		if body.Kind == "remote" {
			s.remotePanelView(c, k, w, &p.acts, body.State)
		}
		if body.Kind == "grid" {
			s.sourceGrid(c, k, w, p, body.Sources)
		}
	})
}

// sourceGrid is the tiles: a picture (or the title's first letter), the app's icon and a title.
func (s *Store) sourceGrid(c *ui.Context, k Ink, w float32, p *pickerState, sources []useSource) {
	tw := (w - 24) / 3
	ui.Row(c).Width(w).Wrap().Gap(12).Children(func() {
		for _, src := range sources {
			tile := ui.Column(c).Width(tw).Gap(6).Padding(6).Radius(8).Background(k.Paper2).Key("sp-tile-" + src.ID).Label(src.Title)
			if p.busy {
				tile.Opacity(.5)
			} else {
				tile.OnClick(func() { s.pickSource(p, src) })
			}
			tile.Children(func() {
				ui.Box(c).Width(tw - 12).Height((tw - 12) * 0.6).Radius(5).Background(k.Card).Clip().Children(func() {
					if src.Thumb == nil {
						ui.Text(c, jsFirstUpper(src.Title)).Font(Serif).FontSize(28).TextColor(k.Muted).Attach(ui.AnchorCenter, ui.AnchorCenter)
					} else if img := p.thumb(src.ID, *src.Thumb); img != nil {
						ui.Image(c, img).Fill().Fit(ui.Contain)
					}
				})
				ui.Text(c, src.Title).Font(Sans).FontSize(12).FontWeight(600).TextColor(k.Ink).SingleLine().Width(tw - 12)
				if src.App != nil && *src.App != src.Title {
					ui.Text(c, *src.App).Font(Sans).FontSize(10.5).TextColor(k.Muted).SingleLine().Width(tw - 12)
				}
			})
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
	useSheet(c, k, ww, wh, 420, 310, "Unlock this Mac", props.Busy, func() { s.closeUnlockSheet(false) }, func(w float32) {
		s.drawLines(c, k, w, unlockSheetLines(props), lineHooks{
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
					in := ui.TextInputBase(c.Key(key), value).Label(label).Font(Sans).FontSize(13).TextColor(k.Ink).CaretColor(k.Ink).
						Width(w).Height(34).Padding(6, 10).Background(k.Paper2).Radius(6).Border(1, k.Rule)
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
	useSheet(c, k, ww, wh, 420, 311, "Set up unlock", false, s.closeGrantSheet, func(w float32) {
		s.drawLines(c, k, w, grantSheetLines(g.phase), lineHooks{act: func(id string) {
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
	useSheet(c, k, ww, wh, 400, 312, "Allow a device to unlock this Mac", p.busy, func() { s.putGrantAway(ask) }, func(w float32) {
		s.drawLines(c, k, w, grantPromptLines(ask, p.err), lineHooks{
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
	ui.Row(c).Width(w).Height(44).Padding(0, 8).Gap(6).AlignItems(ui.Center).Background(k.Card).Border(1, k.Rule).Label("remote keybar").Children(func() {
		color := k.Muted
		if composition != "" {
			color = k.Ink
		}
		ui.Text(c, ls[0].Text).Font(Sans).FontSize(13).TextColor(color).SingleLine().Grow(1).MinWidth(0)
		do := map[string]func(){"paste": acts.paste, "copy": acts.copy, "all": acts.all, "hide": acts.hide}
		titles := map[string]string{"paste": "Paste from this phone into the page", "copy": "Copy what is selected on the page", "all": "Select all in the page’s field", "hide": "Hide the keyboard"}
		for _, l := range ls[1:] {
			fn := do[l.Act]
			ui.Box(c).Height(32).MinWidth(40).Padding(0, 10).Radius(6).Background(k.Paper2).AlignItems(ui.Center).Justify(ui.Center).
				Label(titles[l.Act]).OnClick(func() {
				if fn != nil {
					fn()
				}
			}).Children(func() { ui.Text(c, l.Text).Font(Sans).FontSize(12.5).TextColor(k.Ink).NoWrap() })
		}
	})
}
