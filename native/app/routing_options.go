package app

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	neturl "net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// ── Devices in Launch settings (routing/SheetDevices.tsx) ──

var sheetDevicesRefusal = map[string]string{
	"signed-out":  "Sign in to list your computers.",
	"unavailable": "Your computers could not be listed: this window cannot ask.",
	"offline":     "Your computers could not be listed: cookrew.dev did not answer.",
	"refused":     "Your computers could not be listed: cookrew.dev refused.",
	"malformed":   "Your computers could not be listed: cookrew.dev sent an answer this app cannot read.",
	"failed":      "Your computers could not be listed.",
}

type sheetDevices struct {
	machines []AccountMachine
	problem  string
	read     bool
}

func (s *Store) readSheetDevices(l *launchSheet) {
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		raw, err := s.src.AccountMachines(ctx)
		var a accountAnswer
		problem := ""
		switch {
		case err != nil || json.Unmarshal(raw, &a) != nil:
			problem = sheetDevicesRefusal["failed"]
		case !a.OK:
			problem = sheetDevicesRefusal[a.Reason]
			if problem == "" {
				problem = sheetDevicesRefusal["failed"]
			}
		}
		s.update(func() {
			l.devices = sheetDevices{machines: a.Machines, problem: problem, read: true}
		})
	}()
}

// sheetDeviceRows: this computer, then the others, then sandboxes; online first, then by name.
func sheetDeviceRows(machines []AccountMachine) []AccountMachine {
	rank := func(m AccountMachine) int {
		switch {
		case m.Current:
			return 0
		case m.Sandbox != nil:
			return 2
		}
		return 1
	}
	rows := slices.Clone(machines)
	slices.SortStableFunc(rows, func(a, b AccountMachine) int {
		if d := rank(a) - rank(b); d != 0 {
			return d
		}
		if a.Online != b.Online {
			if a.Online {
				return -1
			}
			return 1
		}
		return strings.Compare(a.Name, b.Name)
	})
	return rows
}

// sheetDeviceCaption: whose sandbox it is, then what it holds.
func sheetDeviceCaption(m AccountMachine, nameOf func(string) string) string {
	var parts []string
	switch {
	case m.Sandbox != nil && m.Sandbox.HostedBy != nil:
		parts = append(parts, "Cloud sandbox · "+m.Sandbox.HostedBy.Account)
	case m.Sandbox != nil:
		host := nameOf(m.Sandbox.By)
		if host == "" {
			host = "another computer"
		}
		parts = append(parts, "Sandbox on "+host)
	}
	switch n := len(m.Workspaces); {
	case n == 1:
		parts = append(parts, "1 workspace")
	case n > 1:
		parts = append(parts, fmt.Sprintf("%d workspaces", n))
	case m.Sandbox == nil:
		parts = append(parts, "No workspaces yet")
	}
	return strings.Join(parts, " · ")
}

func (s *Store) sheetDevicesView(c *ui.Context, k Ink, l *launchSheet, w float32) {
	d := &l.devices
	if !d.read {
		return
	}
	lsSection(c, k, "Devices", "", w)
	if d.problem != "" {
		lsHint(c, k, d.problem, w)
	}
	g := &s.modelGuide
	var peers []source.ModelDesktop
	if g.peers != nil {
		peers = g.peers.Desktops
	}
	nameOf := func(id string) string {
		for _, m := range d.machines {
			if m.ID == id {
				return m.Name
			}
		}
		return ""
	}
	rows := sheetDeviceRows(d.machines)
	// .ls-group: one frame of rows, a hairline between them; each row is a label
	// line with its button and a hint under both.
	// .ls-group's 1.5px frame: a hairline here, which is where the renderer's
	// rows start too (its 1.5 snaps to one device pixel).
	ui.Column(c).Width(w).Border(1, k.Hair2).Background(k.Paper).Label("Sheet devices").Children(func() {
		for n, m := range rows {
			if n > 0 {
				ui.Box(c).FillWidth().Height(1).Background(k.Hair2)
			}
			i := slices.IndexFunc(peers, func(p source.ModelDesktop) bool { return p.ID == m.ID })
			ui.Column(c).FillWidth().Padding(8, 12).Gap(2).Label("Device " + m.Name).Children(func() {
				ui.Row(c).FillWidth().Gap(4).AlignItems(ui.Center).Children(func() {
					dot := k.Dim
					if m.Online {
						dot = routeOK
					}
					// .ls-dot: 7×7, two from its name, a pixel up.
					ui.Box(c).Size(7, 7).Background(dot).Margin(1, 2, 0, 0)
					// 13px over 1.3, as CSS asks; 1.27 is the same line box here, whose
					// rounding is a half-pixel off the renderer's (the hint under it lands on 26).
					// 13px over 1.3 is a 17px line box here and in the renderer; the
					// hint's 11.5 over 1.4 rounds to 17 here and to 16.1 there, so it
					// is set a hair tighter to keep the row at the renderer's 51.
					ui.Text(c, m.Name).Font(Sans).FontSize(13).LineHeight(1.3).FontWeight(600).TextColor(k.Ink).NoWrap()
					if m.Current {
						ui.Text(c, "· This computer").Font(Sans).FontSize(11.5).TextColor(k.Muted).NoWrap()
					}
					ui.Box(c).Grow(1)
					switch {
					case i >= 0 && peers[i].ProviderID != nil:
						p := peers[i]
						lsSmallBtn(c, k, "Stop using", g.busy[m.ID], func() { s.useModelPeer(p, false) }).Label("Stop using " + m.Name)
					case i >= 0 && !m.Current:
						p := peers[i]
						label := "Use its Magpie"
						if g.busy[m.ID] {
							label = "Connecting…"
						}
						lsSmallBtn(c, k, label, g.busy[m.ID] || !m.Online, func() { s.useModelPeer(p, true) }).Label("Use the Magpie of " + m.Name)
					}
				})
				caption := sheetDeviceCaption(m, nameOf) + " · offline"
				if m.Online {
					caption = sheetDeviceCaption(m, nameOf) + " · online"
				}
				if i >= 0 && peers[i].ProviderID != nil {
					caption += " · Models as " + *peers[i].ProviderID + "/…"
				}
				if caption != "" {
					ui.Text(c, caption).Font(Sans).FontSize(11.5).LineHeight(1.39).TextColor(k.Muted).Wrap().Width(w - 27)
				}
				if problem := g.problems[m.ID]; problem != "" {
					routeBad(c, k, problem, w-24)
				} else if i >= 0 && !m.Current && m.Online && peers[i].ProviderID == nil && peers[i].Note != "" && g.remoteOn() {
					// Why it is not connected by itself yet (magpie-remote/auto-connect.ts).
					ui.Text(c, peers[i].Note).Font(Sans).FontSize(11.5).LineHeight(1.39).TextColor(k.Ink).Wrap().Width(w - 27)
				}
			})
		}
	})
	// The "New device" row is the New device sheet's own door, and this app has no
	// such sheet yet: the current version draws it only where it can open one.
}

// lsSmallBtn is .gs-ghost.ls-small-btn: a quiet 12px button in the sheet's rows.
func lsSmallBtn(c *ui.Context, k Ink, label string, disabled bool, do func()) ui.Element {
	b := ui.Box(c).Padding(4, 8).Radius(k.R(4)).Border(1, k.Rule).AlignItems(ui.Center).Label(label).Children(func() {
		ui.Text(c, label).Font(Sans).FontSize(12).TextColor(k.InkSoft).NoWrap()
	})
	return tapButton(b, k.InkSoft, k.R(4), disabled, do)
}

// ── Share with my devices (routing/ShareDevices.tsx, share-devices-store.ts) ──

// shareDevices outlives the panel: a key being made lands here even if Routing closed.
type shareDevices struct {
	list      *source.ShareList
	issued    *source.ShareIssued
	issuing   bool
	confirm   bool
	revoking  map[string]bool
	resolving map[string]bool
	problems  []string
	device    string
	daily     string
	copied    bool
	seq, done uint64
}

func (r *shareDevices) fail(text string) {
	if !slices.Contains(r.problems, text) {
		r.problems = append(r.problems, text)
	}
}

func (s *Store) readShare() {
	api, ok := s.src.(source.ShareDevices)
	if !ok {
		return
	}
	r := &s.share
	if r.revoking == nil {
		r.revoking, r.resolving, r.daily = map[string]bool{}, map[string]bool{}, "20"
	}
	r.seq++
	seq := r.seq
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		list, err := api.ShareList(ctx)
		s.update(func() {
			if seq <= r.done {
				return
			}
			r.done = seq
			if err != nil {
				r.fail(err.Error())
				return
			}
			r.list, r.problems = list, nil
			// The key main still holds until Done shows once more in a reloaded window.
			if r.issued == nil && list.Handover != nil && list.Handover.Key != "" {
				r.issued, r.copied = list.Handover, false
			}
		})
	}()
}

func (s *Store) issueShareKey() {
	api, ok := s.src.(source.ShareDevices)
	r := &s.share
	if !ok || r.issuing || r.issued != nil || !s.modelGuide.remoteOn() {
		return
	}
	device := strings.TrimSpace(r.device)
	daily, err := strconv.ParseFloat(strings.TrimSpace(r.daily), 64)
	if device == "" || err != nil || math.IsNaN(daily) || math.IsInf(daily, 0) || daily <= 0 {
		r.fail("Give the device a name and a daily cap above zero.")
		return
	}
	r.issuing, r.problems = true, nil
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 60*time.Second)
		defer cancel()
		key, err := api.ShareIssue(ctx, device, daily)
		s.update(func() {
			r.issuing = false
			if err != nil {
				r.fail(err.Error())
			} else {
				r.issued, r.copied, r.device = key, false, ""
			}
			s.readShare()
		})
	}()
}

func (s *Store) shareAct(action source.ShareAction, id string) {
	api, ok := s.src.(source.ShareDevices)
	r := &s.share
	if !ok {
		return
	}
	held := r.revoking
	if action == source.ShareResolve || action == source.ShareClear {
		held = r.resolving
	}
	if action == source.ShareDone {
		if r.confirm {
			return
		}
		r.confirm = true
	} else {
		if held[id] {
			return
		}
		held[id] = true
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 45*time.Second)
		defer cancel()
		err := api.ShareAct(ctx, action, id)
		s.update(func() {
			if action == source.ShareDone {
				r.confirm = false
			} else {
				delete(held, id)
			}
			if err != nil {
				r.fail(err.Error())
				return
			}
			if action == source.ShareDone || (action == source.ShareRevoke && r.issued != nil && r.issued.ID == id) {
				r.issued, r.copied = nil, false
			}
			s.readShare()
		})
	}()
}

func (s *Store) shareDevicesView(c *ui.Context, k Ink, w float32) {
	if _, ok := s.src.(source.ShareDevices); !ok {
		return
	}
	r := &s.share
	enabled := s.modelGuide.remoteOn()
	routeSeg(c, k, "Share with my devices", "", w)
	small := func(t string) {
		ui.Text(c, t).Font(Sans).FontSize(11.5).TextColor(k.Muted).Wrap().Width(w-16).Padding(2, 8)
	}
	small("Let your other computers use this Magpie: its accounts, quota and routing groups. Each device gets its own key with a daily cap.")
	var list source.ShareList
	if r.list != nil {
		list = *r.list
	}
	for _, p := range list.Pending {
		busy := r.resolving[p.Name]
		routeBad(c, k, "A key may have been left behind", w)
		routeBad(c, k, fmt.Sprintf("Making a key for “%s” did not finish (%s). Magpie may hold a key of that name that nobody was given. Revoke and check takes back every key of that name and looks for a key still being made.", p.Device, p.At), w)
		if p.Revoked != nil && p.Revoked.Left > 0 {
			routeBad(c, k, fmt.Sprintf("%d key(s) of that name could not be revoked. Try again, or revoke them in Magpie.", p.Revoked.Left), w)
		}
		if p.Checked != nil && p.Checked.Live > 0 {
			routeBad(c, k, fmt.Sprintf("%d Magpie command(s) still making that key are running. Wait for them to end, then check again.", p.Checked.Live), w)
		}
		name := p.Name
		ui.Row(c).Width(w).Wrap().Gap(8).Padding(2, 8).Children(func() {
			label := "Revoke and check"
			if busy {
				label = "Checking…"
			}
			routeBtn(c, k, label, false, busy, func() { s.shareAct(source.ShareResolve, name) })
			routeBtn(c, k, "Clear warning", false, busy || !p.Clearable, func() { s.shareAct(source.ShareClear, name) })
		})
		small("Clearing is offered once a revoke left no key of that name and no command was still making one. A request already inside Magpie could still finish after the check: that window is the known limit.")
	}
	if !enabled {
		small("Existing device keys still work. Revoke a key to cut off that device. To make a new one, turn on Magpie and Magpie remote in Launch settings.")
	}
	if wh := list.Where; wh != nil {
		if !wh.OnNetwork {
			// On a phone its press stands under the words, in both rows here and in the key's below.
			row, room := ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center), w-130
			if w < frRowNarrowW {
				row.Wrap()
				room = w
			}
			row.Children(func() {
				routeBad(c, k, "Magpie here answers only this computer. In Magpie, open Settings › Gateway and share it on the network, then check again.", room)
				again := routeBtn(c, k, "Check again", false, false, s.readShare)
				if room == w {
					again.Margin(0, 0, 4, 8) // on the words' own left edge, as the presses over and under it
				}
			})
		}
		if len(wh.URLs) == 0 {
			small("Other devices reach it at: No LAN or tailnet address found on this computer.")
		} else {
			small("Other devices reach it at: " + strings.Join(wh.URLs, " "))
			small("Plain http only on this computer’s own tailnet address, as Tailscale reports it, which is encrypted underneath. Every other address is given as https: turn on https in Magpie first (Settings › Gateway, or `magpie https on`) and give the other computer Magpie’s CA. Your other computers need neither: Your computers connects them over an encrypted link.")
		}
	}
	if len(r.problems) > 0 {
		routeBad(c, k, strings.Join(r.problems, " "), w)
	}
	switch {
	case r.issued != nil:
		key := r.issued
		ui.Column(c).Width(w).Padding(8).Gap(4).Background(k.Paper2).Border(1.5, k.Gold).Label("Issued key").Children(func() {
			ui.Text(c, key.Device).Font(Sans).FontSize(13).FontWeight(700).TextColor(k.Ink)
			ui.Text(c, key.Key).Font(Mono).FontSize(11.5).TextColor(k.Ink).Wrap().Width(w - 20)
			ui.Text(c, "Copy this key now: it is shown once. It works only after you press Done. On the other computer, open Routing › Add › Another computer’s Magpie.").
				Font(Sans).FontSize(11.5).TextColor(k.Muted).Wrap().Width(w - 20)
			ui.Row(c).Width(w - 20).Wrap().Gap(8).Children(func() {
				label := "Copy key"
				if r.copied {
					label = "Copied"
				}
				routeBtn(c, k, label, true, false, func() {
					c.WriteClipboardThen(key.Key, func(err error) { r.copied = err == nil })
				})
				routeBtn(c, k, "Done: turn it on", false, r.confirm, func() { s.shareAct(source.ShareDone, key.ID) })
			})
		})
	case enabled:
		ui.Row(c).Width(w).Wrap().Gap(8).Padding(2, 8).AlignItems(ui.End).Children(func() {
			field := func(key, label, hint string, v *string, fw float32) {
				ui.Column(c).Gap(2).Children(func() {
					ui.Text(c, label).Font(Sans).FontSize(11).TextColor(k.Muted)
					imeTextInputBase(c.Key(key), v).Label(label).Placeholder(hint).PlaceholderColor(k.Muted).Font(Sans).FontSize(12.5).
						TextColor(k.Ink).Background(k.Paper2).Border(1, k.Hair2).Padding(5, 7).Width(fw).OnSubmit(s.issueShareKey)
				})
			}
			field("share-device", "Device name", "laptop", &r.device, 180)
			field("share-daily", "Daily cap (USD)", "", &r.daily, 110)
			label := "Make a key"
			if r.issuing {
				label = "Making…"
			}
			routeBtn(c, k, label, true, r.issuing, s.issueShareKey)
		})
	}
	if len(list.Keys) == 0 {
		small("No device has a key yet.")
	}
	for _, key := range list.Keys {
		id := key.ID
		limit := ""
		if key.Limit != nil {
			limit = *key.Limit
		}
		ui.Row(c).Width(w).Gap(8).Padding(2, 8).AlignItems(ui.Center).Children(func() {
			if w >= frRowNarrowW {
				ui.Text(c, key.Device).Font(Sans).FontSize(12.5).FontWeight(700).TextColor(k.Ink)
				ui.Text(c, limit).Font(Sans).FontSize(11.5).TextColor(k.Muted).Grow(1)
			} else {
				ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Children(func() {
					ui.Text(c, key.Device).Font(Sans).FontSize(12.5).FontWeight(700).TextColor(k.Ink)
					if limit != "" {
						ui.Text(c, limit).Font(Sans).FontSize(11.5).TextColor(k.Muted)
					}
				})
			}
			routeBtn(c, k, "Revoke", false, r.revoking[id], func() { s.shareAct(source.ShareRevoke, id) }).Label("Revoke " + key.Device)
		})
	}
}

// ── the sign-in a running line waits on (RoutingSections.tsx · SignInLink) ──

var (
	signInWords = regexp.MustCompile(`(?i)sign(?:ing)?[ -]?in|log[ -]?in|oauth|authenticat|authori[sz]e`)
	signInURLs  = regexp.MustCompile("https?://[^\\s'\"<>`]+")
	localURL    = regexp.MustCompile(`(?i)^https?://(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:/|$)`)
	urlTail     = regexp.MustCompile(`[.,;:)\]]+$`)
)

// signInURL is setup-line-state.ts · signInUrl: the last page to open, never a callback on this Mac.
func signInURL(text string) string {
	last := ""
	for _, u := range signInURLs.FindAllString(text, -1) {
		u = urlTail.ReplaceAllString(u, "")
		if !localURL.MatchString(u) {
			last = u
		}
	}
	return last
}

// oauthURL is oauthPending: a sign-in word and a page to open, in what the line printed after itself.
func oauthURL(line, said string) string {
	if at := strings.LastIndex(said, line); at >= 0 {
		said = said[at+len(line):]
	}
	said = signInURLs.ReplaceAllStringFunc(said, func(u string) string {
		if strings.Contains(line, u) {
			return ""
		}
		return u
	})
	if !signInWords.MatchString(said) {
		return ""
	}
	return signInURL(said)
}

func (s *Store) signInLink(c *ui.Context, k Ink, w float32) {
	run := s.setupRun
	if run == nil || !run.running {
		return
	}
	url := oauthURL(run.line, run.lastLine)
	if url == "" {
		return
	}
	host := url
	if u, err := neturl.Parse(url); err == nil && u.Host != "" {
		host = u.Host
	}
	row, room := ui.Row(c).Width(w).Padding(6, 10).Gap(10).Background(k.Paper2).Border(1.5, k.Gold).AlignItems(ui.Center).Label("Sign-in waiting"), w-200
	if w < frRowNarrowW {
		row.Wrap()
		room = w - 23
	}
	row.Children(func() {
		ui.RichText(c, ui.Span{Text: "Sign-in waiting", Font: Sans, Size: 12, Weight: 700, Color: k.Ink},
			ui.Span{Text: " · " + host + " — open it here, then come back; a code it gives you goes into the Setup terminal below.", Font: Sans, Size: 12, Color: k.Ink}).
			Wrap().Width(room)
		if room == w-200 {
			ui.Spacer(c)
		}
		routeBtn(c, k, "Open sign-in page", true, false, func() { go mygo.Shell.OpenExternal(url) })
	})
}
