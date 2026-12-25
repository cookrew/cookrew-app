package app

import (
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// ProfileSheet.tsx's PROFILE, DEVICES and WORKSPACES panes, and DeleteAccountRow.tsx.

var kindLabel = map[string]string{"desktop": "DESKTOP", "phone": "PHONE", "browser": "BROWSER", "watch": "WATCH", "legacy": "KEY"}

func (s *Store) accountProfileView(c *ui.Context, k Ink, w float32) {
	p, status := s.account.sheet, s.account.status
	if p.editing == nil {
		name := p.profile.DisplayName
		if name == "" {
			name = status.Username
		}
		if p.profile.ClaimedAt > 0 {
			name += lit("ProfileSheet.tsx", " · member since ") + jsDate(p.profile.ClaimedAt)
		}
		// .gs-sub with the bare EDIT inline after it.
		ui.Row(c).Width(w).Height(21).Gap(3.5).AlignItems(ui.Center).Children(func() {
			p1Sub(c, k, name)
			p1Btn(c, k, lit("ProfileSheet.tsx", "EDIT"), "act", false, func() {
				v := p.profile.DisplayName
				p.editing = &v
			})
		})
	} else {
		save := func() {
			next := *p.editing
			p.editing = nil
			s.accountCall("setProfile", []any{map[string]string{"displayName": trimSpace(next)}}, func(data []byte, err error) {
				r, err := readReply(data, err)
				switch {
				case err != nil:
					p.problem = problemSentence("DISPLAY_NAME", err)
				case r.ok():
					var profile accountProfileData
					if json.Unmarshal(r.Value, &profile) == nil {
						p.profile = profile
						s.account.face = profile.AccountFace
					}
				default:
					p.problem = refusalSentence(r.Reason, r.Message, status.Username)
				}
			})
		}
		ui.Row(c).Width(w).Gap(8).Children(func() {
			in := accountField(c, k, "display", lit("ProfileSheet.tsx", "Display name"), lit("ProfileSheet.tsx", "Your name"), p.editing, false, false).Grow(1).AutoFocus()
			if in.Submitted() {
				save()
			}
			acctBtn(c, k, lit("ProfileSheet.tsx", "SAVE"), "primary", false, save)
		})
	}
	if status.EnvUsername != "" && status.EnvUsername != status.Username {
		accountHint(c, k, envIgnoredSentence(status.EnvUsername, status.Username), "dim", w)
	}
	s.deleteAccountRow(c, k, w)
}

// proofRow is the step-up under a confirmation: the password, or on an account with none a trip.
func (s *Store) proofRow(c *ui.Context, k Ink, w float32, verb string, act func()) {
	p, status := s.account.sheet, s.account.status
	if status.Passwordless {
		accountHint(c, k, cp("PROVIDER_COPY.STEP_UP"), "dim", w)
	}
	ready := status.Passwordless || p.stepUp != ""
	ui.Row(c).Width(w).Gap(8).Children(func() {
		if !status.Passwordless {
			in := accountField(c, k, "stepup", lit("ProfileSheet.tsx", "Password"), lit("ProfileSheet.tsx", "password"), &p.stepUp, true, p.busy).Grow(1)
			if in.Submitted() && ready {
				act()
			}
		}
		acctBtn(c, k, verb, "revoke", p.busy || !ready, act)
		acctBtn(c, k, lit("ProfileSheet.tsx", "KEEP"), "ghost", p.busy, func() { p.confirming, p.stepUp = "", "" })
	})
}

// stepAct runs an act that may wait on a provider: the sheet shows the trip until it ends.
func (s *Store) stepAct(channel string, input any, doing string, done func(accountReply)) {
	p, status := s.account.sheet, s.account.status
	p.busy, p.problem, p.trip = true, "", status.Passwordless
	s.accountCall(channel, []any{input}, func(data []byte, err error) {
		p.busy, p.trip, p.stepUp = false, false, ""
		r, err := readReply(data, err)
		switch {
		case err != nil:
			p.problem = problemSentence(doing, err)
		case r.ok():
			done(r)
		default:
			p.problem = refusalSentence(r.Reason, r.Message, status.Username)
		}
	})
}

func (s *Store) accountDevicesView(c *ui.Context, k Ink, w float32) {
	p, status := s.account.sheet, s.account.status
	now := time.Now().UnixMilli()
	// NEW DEVICE opens new-thing/DesktopDeviceCreation (DevicePairing.tsx).
	p1Btn(c, k, "＋ "+lit("DevicePairing.tsx", "NEW DEVICE"), "ghost", p.busy, s.openNewDevice)
	p1Heading(c, k, lit("ProfileSheet.tsx", "Paired devices"))
	onAccount, admittedHere := map[string]bool{}, map[string]bool{}
	for _, d := range p.profile.Devices {
		onAccount[d.ID] = true
	}
	for _, a := range p.admitted {
		admittedHere[a.DeviceID] = true
	}
	row := func(kind, name, state string, thimac bool, buttons, stepUp func()) {
		p1DeviceRow(c, k, w, kind, name, state, thimac, buttons, stepUp)
	}
	for _, d := range p.profile.Devices {
		name := deviceName(d.Name)
		kind := kindLabel[d.Kind]
		if kind == "" {
			kind = "DEVICE"
		}
		key := d.ID
		if d.Current {
			key = "self"
		}
		toggle := func() {
			p.stepUp = ""
			if p.confirming == key {
				p.confirming = ""
			} else {
				p.confirming = key
			}
		}
		var stepUp func()
		if p.confirming == key {
			if d.Current {
				stepUp = func() {
					accountText(c, k, signOutSentence(status.Username), w)
					s.proofRow(c, k, w, lit("ProfileSheet.tsx", "SIGN OUT"), func() {
						s.stepAct("signOut", p.stepUp, "SIGN_OUT", func(r accountReply) { s.landed(false, r.Value) })
					})
				}
			} else {
				id := d.ID
				stepUp = func() {
					accountText(c, k, revokeSentence(name), w)
					s.proofRow(c, k, w, lit("ProfileSheet.tsx", "REVOKE"), func() {
						s.stepAct("revoke", map[string]string{"deviceId": id, "password": p.stepUp}, "REVOKE", func(accountReply) {
							p.confirming = ""
							s.loadAccountTab()
						})
					})
				}
			}
		}
		if d.Current {
			row(kind, name, lit("ProfileSheet.tsx", "THIS MAC"), true, func() {
				p1Btn(c, k, lit("ProfileSheet.tsx", "SIGN OUT ON THIS MAC"), "revoke", p.busy, toggle)
			}, stepUp)
		} else {
			row(kind, name, lit("ProfileSheet.tsx", "LAST SEEN")+" "+lastSeen(d.LastSeenAt, now), false, func() {
				if _, ok := s.src.(source.SealPeers); ok && d.Kind == "desktop" {
					p1Btn(c, k, "COMPARE WORDS", "act", p.busy, func() { s.compareSealPeer(d.ID) }).Label("Compare words with " + name)
				}
				if admittedHere[d.ID] {
					p1Btn(c, k, lit("ProfileSheet.tsx", "FORGET HERE"), "act", p.busy, func() { s.forgetAdmitted(d.ID) }).
						Label("Forget " + name + " on this Mac only")
				}
				p1Btn(c, k, lit("ProfileSheet.tsx", "REVOKE"), "revoke", p.busy, toggle).Label(tpl(lit("ProfileSheet.tsx", "Revoke ${deviceName(device.name)}"), "deviceName(device.name)", name))
			}, stepUp)
		}
	}
	local := false
	for _, a := range p.admitted {
		if onAccount[a.DeviceID] {
			continue
		}
		local = true
		name := a.Name
		if name == "" {
			name = a.DeviceID
		}
		id := a.DeviceID
		row("DEVICE", name, lit("ProfileSheet.tsx", "LAST SEEN")+" "+lastSeen(a.LastSeenAt, now), false, func() {
			p1Btn(c, k, lit("ProfileSheet.tsx", "FORGET"), "revoke", p.busy, func() { s.forgetAdmitted(id) }).Label("Forget " + name + " on this Mac")
		}, nil)
	}
	if len(p.profile.Devices)+len(p.admitted) == 0 {
		accountHint(c, k, lit("ProfileSheet.tsx", "No devices listed yet."), "dim", w)
	}
	// Only a row the account does not know (or a watch here) earns the note; an
	// admission under a device the account lists does not (rows.some, TS).
	if local {
		p1Hint(c, k, lit("ProfileSheet.tsx", "FORGET only ends what this Mac lets in; the account is not touched."), w)
	}
}

func (s *Store) forgetAdmitted(id string) {
	p := s.account.sheet
	p.busy = true
	s.accountCall("forgetAdmitted", []any{id}, func(data []byte, err error) {
		p.busy = false
		var forgot bool
		if err == nil && json.Unmarshal(data, &forgot) == nil && forgot {
			s.loadAccountTab()
			return
		}
		p.problem = problemSentence("FORGET", err)
	})
}

func (s *Store) accountWorkspacesView(c *ui.Context, k Ink, w float32) {
	p, status := s.account.sheet, s.account.status
	// .cr-acct-workspaces: a soft rule under each name, 6 above and below it.
	for _, ws := range s.List.Workspaces {
		ui.Column(c).Width(w).Children(func() {
			ui.Box(c).Width(w).Padding(6, 0).Children(func() {
				ui.Text(c, ws.Name).Font(Sans).FontSize(13).TextColor(k.Ink).SingleLine().Width(w)
			})
			ui.Box(c).Width(w).Height(1).Background(k.Hair2)
		})
	}
	if len(s.List.Workspaces) == 0 {
		ui.Box(c).Padding(6, 0).Children(func() {
			ui.Text(c, lit("ProfileSheet.tsx", "No workspaces on this Mac.")).Font(Sans).FontSize(13).TextColor(k.Muted)
		})
	}
	// .cr-acct-toggle: the box and its sentence, 12 under the list.
	label := lit("ProfileSheet.tsx", "Reachable from my other devices")
	tapFeel(ui.Row(c).Width(w).Height(19).Margin(12, 0, 0, 0).Gap(8).AlignItems(ui.Center).Label(label).OnClick(func() {
		if p.busy {
			return
		}
		p.busy = true
		s.accountCall("workspacesReachable", []any{!status.WorkspacesReachable}, func(data []byte, err error) {
			p.busy = false
			if err != nil {
				p.problem = problemSentence("PROFILE", err)
				return
			}
			s.refreshAccount()
		})
	}), k.Ink, 0).Children(func() {
		ui.Box(c).Size(13, 13).Border(1, k.Rule).Radius(k.R(2)).Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			if status.WorkspacesReachable {
				ui.Text(c, "✓").Font(Sans).FontSize(10).TextColor(k.Ink)
			}
		})
		ui.Text(c, label).Font(Sans).FontSize(12.5).TextColor(k.Ink)
	})
	ui.Box(c).Width(w).Margin(10, 0, 0, 0).Children(func() {
		ui.Text(c, cp("ACCOUNT_COPY.WORKSPACES_NOTE")).Font(Sans).FontSize(11).LineHeight(1.27).TextColor(k.Muted).Wrap().Width(w)
	})
}

func (s *Store) deleteAccountRow(c *ui.Context, k Ink, w float32) {
	p, status := s.account.sheet, s.account.status
	if !p.deleting {
		// .cr-acct-delete-open: 28 under what is above it.
		ui.Row(c).Margin(28, 0, 0, 0).Children(func() {
			p1Btn(c, k, lit("DeleteAccountRow.tsx", "DELETE ACCOUNT"), "revoke", false, func() { p.deleting = true })
		})
		return
	}
	accountText(c, k, cp("DELETE.WARNING"), w)
	accountLabel(c, k, lit("DeleteAccountRow.tsx", "THIS DELETES"))
	for _, line := range deleteAccountTakes {
		accountHint(c, k, "• "+line, "dim", w)
	}
	accountLabel(c, k, lit("DeleteAccountRow.tsx", "THIS STAYS"))
	for _, line := range deleteAccountKeeps {
		accountHint(c, k, "• "+line, "dim", w)
	}
	confirm := tpl(lit("DeleteAccountRow.tsx", "Type ${username} to confirm"), "username", status.Username)
	accountField(c, k, "delete-confirm", confirm, confirm, &p.deleteTyped, false, p.busy).Width(w)
	if !status.Passwordless {
		accountField(c, k, "delete-password", lit("DeleteAccountRow.tsx", "Your password"), "Your password", &p.deletePassword, true, p.busy).Width(w)
	}
	if p.trip {
		accountHint(c, k, cp("PROVIDER_COPY.WAITING"), "dim", w)
	}
	ready := p.deleteTyped == status.Username && (status.Passwordless || p.deletePassword != "") && !p.busy
	ui.Row(c).Gap(8).Children(func() {
		acctBtn(c, k, lit("DeleteAccountRow.tsx", "DELETE MY ACCOUNT"), "revoke", !ready, func() {
			input := map[string]string{"confirm": p.deleteTyped, "password": p.deletePassword}
			p.deletePassword = ""
			s.stepAct("delete", input, "DELETE_ACCOUNT", func(r accountReply) { s.landed(false, r.Value) })
		})
		acctBtn(c, k, lit("DeleteAccountRow.tsx", "CANCEL"), "ghost", p.busy, func() {
			p.deleting, p.deleteTyped, p.deletePassword = false, "", ""
		})
	})
}

func trimSpace(s string) string {
	for len(s) > 0 && (s[0] == ' ' || s[0] == '\t' || s[0] == '\n') {
		s = s[1:]
	}
	for len(s) > 0 && (s[len(s)-1] == ' ' || s[len(s)-1] == '\t' || s[len(s)-1] == '\n') {
		s = s[:len(s)-1]
	}
	return s
}
