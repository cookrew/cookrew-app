package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// M17 · zoom/MachineTrustRow.tsx and zoom/machine-trust.ts: while the registry
// asks this machine for its one proof AND another machine is online behind it,
// the proof, said as what it is. It stands over the composer of the crew's page:
// the devices stop it was written for is not reached any more (store.go · goStop),
// and a computer signed in without the proof said nothing at all (12-25, Windows).

const (
	// One sign-in (owner 2026-12-04): the press signs this machine in again at auth.cookrew.dev.
	m17TrustButton = "Sign in again at auth.cookrew.dev to see your other machines"
	m17TrustHow    = "With your account password or a passkey. The sign-in on this Mac did not include one: Google, GitHub or a code alone does not."
	m17TrustEvery  = 30 * time.Second
)

// m17TrustRow is useMachineTrust's state and the row's own.
type m17TrustRow struct {
	asked   bool
	known   bool // the registry answered
	trusted bool
	busy    bool
	failed  bool
	putOff  bool // Not now: until the dock is opened, or the app next starts
	at      time.Time
}

// m17BlockedByTrust is machine-trust.ts · blockedByTrust: the others online but not read.
func m17BlockedByTrust(ms []Machine) int {
	n := 0
	for _, m := range ms {
		if !m.Local && m.Online && m.Snapshot == nil {
			n++
		}
	}
	return n
}

// m17TrustLine is machine-trust.ts · machineTrustLine; ok false: no row.
func m17TrustLine(known, trusted bool, blocked int, platform string) (text, how string, ok bool) {
	if !known || trusted || blocked == 0 {
		return "", "", false
	}
	return machineCopy(m17TrustButton, platform), machineCopy(m17TrustHow, platform), true
}

func (s *Store) m17TrustAsk(src source.MachineTrust) {
	t := &s.m17.proof
	if t.asked && time.Since(t.at) < m17TrustEvery {
		return
	}
	t.asked, t.at = true, time.Now()
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		raw, err := src.TrustState(ctx)
		if err != nil {
			return
		}
		var st *struct {
			Trusted bool `json:"trusted"`
		}
		_ = json.Unmarshal(raw, &st)
		s.update(func() {
			if st == nil {
				s.m17.proof.known = false
				return
			}
			s.m17.proof.known, s.m17.proof.trusted = true, st.Trusted
		})
	}()
	s.wakeAfter(m17TrustEvery)
}

// m17TrustPlace: the crew's page of this window's own machine, nothing opened over it.
func (s *Store) m17TrustPlace() bool {
	if s.full != "" || s.item != "" || s.p6.guest != nil || s.p6.guestIn {
		return false
	}
	return s.stop == StopDevices || s.stop == StopAgents && agentsDockOn
}

// m17TrustRowView draws the row over the composer, when there is one.
func (s *Store) m17TrustRowView(c *ui.Context, k Ink, w float64) {
	src, ok := s.src.(source.MachineTrust)
	if !ok || !s.m17TrustPlace() {
		steadyGap(c)
		return
	}
	s.m17TrustAsk(src)
	t := &s.m17.proof
	if s.adock.open {
		t.putOff = false // the computers are what the person is looking for
	}
	if t.putOff {
		steadyGap(c)
		return
	}
	text, how, ok := m17TrustLine(t.known, t.trusted, m17BlockedByTrust(s.Machines), hostPlatformOf(false))
	if !ok {
		// The line comes when the answer does (m17TrustAsk): its place is kept till then.
		steadyGap(c)
		return
	}
	ask := text
	switch {
	case t.busy:
		ask = "Waiting for you in the browser…"
	case t.failed:
		ask = text + " · try again"
	}
	// .zv-trust-bar: min(64ch + 26, 100% - 24), the ch of its own 16px Inter; 132 over the foot.
	ch, _ := c.MeasureText(0, ui.Span{Text: "0", Font: Sans, Size: 16})
	width := float32(min(w-24, float64(64*ch+26)))
	bottom := float32(132)
	if s.stop == StopAgents {
		bottom = chatFoot(w) + f32(s.pr.grow) + 8
		if s.nudge.settled && s.nudgeEligible() {
			bottom = max(bottom, 96+52+8) // over "No AI account yet", which a new computer shows as well
		}
	}
	ui.Row(c).Absolute().Bottom(bottom).Left(0).Right(0).Justify(ui.Center).ZIndex(44).PassThrough().Children(func() {
		ui.Row(c).Width(width).Justify(ui.Center).PassThrough().Children(func() {
			// .zv-trust-go: as wide as its words, up to the bar; 6/12 in on its hairline, radius 16.
			// The mono sits low here: 2px over the how line, 1 alone.
			lift := float32(2)
			if t.busy {
				lift = 1
			}
			b := ui.Column(c).MaxWidth(width).Margin(6, 0, 6, 0).Padding(6, 12).Border(1, k.Hair2).Radius(k.R(16)).Background(k.Card).
				AlignItems(ui.Center).Children(func() {
				ui.Text(c, ask).Font(Mono).FontSize(12).FontWeight(500).LineHeight(1.4).TextColor(k.Ink).Wrap().TextAlign(ui.Center).MaxWidth(width-26).Margin(-lift, 0, lift, 0)
				if !t.busy {
					ui.Text(c, how).Font(Mono).FontSize(11).LineHeight(1.4).TextColor(k.Muted).Wrap().TextAlign(ui.Center).MaxWidth(width-26).Margin(1, 0, 1, 0) // 2 above, the mono lifted 1
				} else {
					steadyGap(c)
				}
			}).Key("zv-trust-go").Label(ask)
			if t.busy {
				b.Opacity(.7) // :disabled
			} else {
				tapFeel(b.OnClick(func() { s.m17Prove(src) }), k.Ink, k.R(16))
			}
			if s.stop == StopAgents && !t.busy {
				tapFeel(ui.Box(c).Padding(6, 12).Margin(6, 0, 0, 6).Radius(k.R(16)).Border(1, k.Hair2).Background(k.Card).
					Label("Not now: connect to your other machines later").OnClick(func() { t.putOff = true }), k.Ink, k.R(16)).Children(func() {
					ui.Text(c, "Not now").Font(Mono).FontSize(12).LineHeight(1.4).TextColor(k.Muted).NoWrap()
				})
			}
		})
	})
}

func (s *Store) m17Prove(src source.MachineTrust) {
	t := &s.m17.proof
	if t.busy {
		return
	}
	t.busy, t.failed = true, false
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Minute)
		defer cancel()
		ok, err := src.ProveMachine(ctx)
		s.update(func() {
			s.m17.proof.busy = false
			if err == nil && ok {
				s.m17.proof.known, s.m17.proof.trusted = true, true
			} else {
				s.m17.proof.failed = true
			}
		})
	}()
}
