package app

import (
	"github.com/egoist/mygo/ui"
)

// reauthEntryView is ReauthAccountEntry.tsx in auth-gate.css's dress (P1):
// a sentence while it enters or when it has something to say; otherwise
// .cr-reauth-enter — the lede, the passkey (the full-width primary, 14 under)
// when offered, and the password label over .cr-reauth-row (the 41-tall field
// and Enter beside it, 8 apart, the button stretched to the row), then the
// refusal in the gate's red.
func (s *Store) reauthEntryView(c *ui.Context, k Ink, w float32, e *reauthEntry) {
	g := &s.account.reauth
	switch e.phase {
	case "entering":
		p1GateBody(c, sc("REAUTH_COPY.enterEntering"), w)
		return
	case "said":
		p1GateBody(c, e.sentence, w)
		return
	}
	ui.Column(c).Width(w).Children(func() {
		p1GateBody(c, machineSentence(sc("REAUTH_COPY.enterLede"), g.platform), w)
		if e.options.Passkey && e.options.PasskeyOffered {
			label := sc("REAUTH_COPY.enterPasskey")
			b := ui.Row(c).Width(w).Height(36).Margin(0, 0, 14, 0).Radius(k.R(5)).Background(k.Gold).Justify(ui.Center).AlignItems(ui.Center).Label(label).Children(func() {
				ui.Text(c, k.caps(label)).Font(k.mono()).FontSize(9.5).LetterSpacing(k.track(.76)).TextColor(k.Ink).NoWrap()
			})
			if e.busy {
				b.Opacity(.35)
			} else {
				b.OnClick(func() { s.reauthProve(e, nil) })
			}
		}
		if !e.options.Password {
			if e.line != "" {
				p1GateError(c, e.line, w)
			}
			return
		}
		submit := func() {
			if !e.busy && e.password != "" {
				typed := e.password
				s.reauthProve(e, &typed)
			}
		}
		// The lede's lines are 18.6 apart; MyGo rounds the block up a pixel that
		// Chrome does not, so the label takes it back.
		ui.Box(c).Margin(-1, 0, 0, 0).Children(func() { p1GateLabel(c, sc("REAUTH_COPY.enterPassword")) })
		verb := sc("REAUTH_COPY.enterGo")
		if e.busy {
			verb = sc("REAUTH_COPY.checking")
		}
		vw, _ := c.MeasureText(0, ui.Span{Text: k.caps(verb), Font: k.mono(), Size: 8.5, LetterSpacing: k.track(.68)})
		bw := vw + 16 + 2
		ui.Row(c).Width(w).Height(41).Gap(8).Children(func() {
			in := imeTextInputBase(c.Key("account-field-reauth-password"), &e.password).Label(sc("REAUTH_COPY.enterPassword")).
				Width(w-8-bw).Height(41).Padding(0, 12).Font(k.mono()).FontSize(16).TextColor(p1GateInk).
				Background(p1GateBg).Border(1, p1GateLine).Radius(k.R(8)).Password()
			if in.Submitted() {
				submit()
			}
			p1SmBtn(c, k, verb, true, e.busy || e.password == "", submit).Width(bw).Height(41).Justify(ui.Center)
		})
		if e.line != "" {
			p1GateError(c, e.line, w)
		}
	})
}

// p1GateError is .cr-reauth-error: 11/1.5 in the gate's red, 10 above.
func p1GateError(c *ui.Context, text string, w float32) {
	ui.Text(c, text).Font(Sans).FontSize(11).LineHeight(1.5).TextColor(p1GateBad).Wrap().Width(w).Margin(10, 0, 0, 0).Label(text)
}
