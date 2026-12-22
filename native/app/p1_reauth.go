package app

import (
	"context"

	"github.com/egoist/mygo/ui"
)

// ReauthOverlay.tsx as auth-gate.css draws it (P1). The gate is not dressed by
// the ink theme: its own --cr-* fallbacks — a #faf8f4 veil at .82 (the
// renderer also blurs what is behind it 6px; MyGo has no backdrop filter), a
// #fffdf8 card 420 across with a #d9d2c4 line, radius 10, 20 in, under a soft
// 0/12/40 shadow — and Inter throughout but the house's small buttons.
var (
	p1GateInk   = ui.Hex("#2d2a20")
	p1GateDim   = ui.Hex("#6b6455")
	p1GateLine  = ui.Hex("#d9d2c4")
	p1GateBg    = ui.Hex("#faf8f4")
	p1GatePanel = ui.Hex("#fffdf8")
	p1GateBad   = ui.Hex("#b4453a")
)

func (s *Store) reauthOverlay(c *ui.Context, k Ink, w, h float32) {
	g := &s.account.reauth
	if g.door == nil || g.blocked == "" || g.dismissed {
		return
	}
	onConsole := g.door.OnConsole()
	if onConsole && g.blocked != "read-only" {
		return
	}
	s.readReauthAccount()
	readOnly := g.blocked == "read-only"
	leads := !readOnly && g.kind != "asking" && g.kind != "token-only" && g.kind != ""
	title := sc("REAUTH_COPY.title")
	if readOnly {
		title = sc("REAUTH_COPY.readOnlyTitle")
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(300).Background(p1GateBg.Alpha(.82)).AlignItems(ui.Center).Justify(ui.Center).OnClick(func() {}).Children(func() {
		cw := min(float32(420), w-48)
		inner := cw - 42
		// The line is inset, so the padding carries it: 1 + 20.
		ui.Column(c).Width(cw).Padding(21).Background(p1GatePanel).InsetShadow(0, 0, 0, 1, p1GateLine).Radius(k.R(10)).
			Shadow(0, 12, 40, 0, k.shadow(ui.RGB(0, 0, 0).Alpha(.18))).Label(title).Children(func() {
			// .cr-reauth-title: 700 15 at -.01em, 8 under.
			ui.Text(c, title).Font(Sans).FontSize(15).FontWeight(700).LetterSpacing(-.15).LineHeight(19.0/15).TextColor(p1GateInk).Margin(0, 0, 8, 0).Translate(0, -1)
			if !leads {
				p1GateBody(c, reauthMessage(g.blocked, g.platform), inner)
				s.reauthTokenForm(c, k, inner, readOnly)
				return
			}
			if g.kind == "enter" && g.entry != nil {
				s.reauthEntryView(c, k, inner, g.entry)
			} else {
				sentence := sc("REAUTH_COPY.enterSignIn")
				if g.kind == "elsewhere" {
					sentence = sc("REAUTH_COPY.enterElsewhere")
				}
				p1GateBody(c, machineSentence(sentence, g.platform), inner)
			}
			// .cr-reauth-fold: the token, folded under the account's way in — 16
			// above, a line, 12 in; its summary 11 in the dim, 10 under.
			ui.Column(c).Width(inner).Margin(16, 0, 0, 0).Padding(12, 0, 0, 0).BorderWidth(1, 0, 0, 0).BorderColor(p1GateLine).Children(func() {
				tapFeel(ui.Text(c, map[bool]string{false: "▸ ", true: "▾ "}[g.tokenOpen]+sc("REAUTH_COPY.enterToken")).Font(Sans).FontSize(11).TextColor(p1GateDim).
					Label(sc("REAUTH_COPY.enterToken")).OnClick(func() { g.tokenOpen = !g.tokenOpen }), k.Ink, 0).Margin(0, 0, 10, 0)
				if !g.tokenOpen {
					return
				}
				p1GateBody(c, reauthMessage(g.blocked, g.platform), inner)
				s.reauthTokenForm(c, k, inner, readOnly)
			})
		})
	})
}

// p1GateBody is .cr-reauth-body: 12/1.55 in the gate's dim, 16 under.
func p1GateBody(c *ui.Context, text string, w float32) {
	// On Chrome's baseline (p1BodyLift: 12 at 1.55 — 18.6 — is one row low in MyGo).
	p1BodyLift(ui.Text(c, text).Font(Sans).FontSize(12).LineHeight(1.55).TextColor(p1GateDim).Wrap().Width(w).Margin(0, 0, 16, 0), 12, 18.6)
}

func (s *Store) reauthTokenForm(c *ui.Context, k Ink, w float32, readOnly bool) {
	g := &s.account.reauth
	submit := func() {
		token := tokenFromInput(g.pasted)
		if token == "" {
			g.problem = machineSentence(sc("REAUTH_COPY.shape"), g.platform)
			return
		}
		g.busy, g.problem = true, ""
		door, code := g.door, connectCodeFromInput(g.pasted)
		s.reauthRun(func(ctx context.Context) func() {
			kept, err := door.Keep(ctx, token, code)
			return func() {
				g.busy = false
				switch {
				case err != nil:
					g.problem = lit("ReauthOverlay.tsx", "Could not reach Cookrew: ") + err.Error()
				case !kept:
					g.problem = machineSentence(sc("REAUTH_COPY.refused"), g.platform)
				default:
					g.pasted = ""
				}
			}
		})
	}
	p1GateLabel(c, sc("REAUTH_COPY.label"))
	// .cr-reauth-input: 41 tall, 10/12 in, a #d9d2c4 line, radius 8, the monospace at 16.
	in := imeTextInputBase(c.Key("account-field-reauth"), &g.pasted).Label(sc("REAUTH_COPY.label")).Placeholder(sc("REAUTH_COPY.placeholder")).
		PlaceholderColor(ui.Hex("#757575")).Height(41).Padding(0, 12).Font(Mono).FontSize(16).TextColor(p1GateInk).
		Background(p1GateBg).Border(1, p1GateLine).Radius(k.R(8)).Width(w).Password()
	if in.Submitted() {
		submit()
	}
	if g.problem != "" {
		// .cr-reauth-error: 11/1.5 in the gate's red, 10 above.
		ui.Text(c, g.problem).Font(Sans).FontSize(11).LineHeight(1.5).TextColor(p1GateBad).Wrap().Width(w).Margin(10, 0, 0, 0).Label(g.problem)
	}
	// .cr-reauth-actions: 16 above, at the right, 8 apart.
	ui.Row(c).Width(w).Margin(16, 0, 0, 0).Gap(8).Justify(ui.End).Children(func() {
		if readOnly {
			p1SmBtn(c, k, sc("REAUTH_COPY.continueReadOnly"), false, false, func() { g.dismissed = true })
		}
		verb := sc("REAUTH_COPY.pair")
		if g.busy {
			verb = sc("REAUTH_COPY.checking")
		}
		p1SmBtn(c, k, verb, true, g.busy, submit)
	})
}

// p1SmBtn is .cr-btn.sm in the ink theme: 20 tall, 3/8 in, radius 5, mono 8.5
// at .08em upper; cream in a 1px rule, or (primary) gold with no line.
func p1SmBtn(c *ui.Context, k Ink, label string, primary, disabled bool, do func()) ui.Element {
	bg, line := k.Card, k.Rule
	if primary {
		bg, line = k.Gold, ui.Transparent
	}
	b := ui.Row(c).Height(20).Padding(0, 8).Radius(k.R(5)).Background(bg).Border(1, line).AlignItems(ui.Center).Label(label).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(8.5).LetterSpacing(.68).TextColor(k.inkOn(primary)).NoWrap()
	})
	if disabled {
		b.Opacity(.35) // .cr-btn:disabled
	} else {
		tapFeel(b.OnClick(do), k.Ink, k.R(5))
	}
	return b
}

// p1GateLabel is .cr-reauth-label: 600 10 at .06em, upper, 6 under.
func p1GateLabel(c *ui.Context, text string) {
	ui.Box(c).Height(12).Margin(0, 0, 6, 0).Children(func() {
		ui.Text(c, Caps(text)).Font(Sans).FontSize(10).FontWeight(600).LetterSpacing(.6).TextColor(p1GateDim).NoWrap()
	})
}
