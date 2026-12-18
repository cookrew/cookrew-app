package app

import "github.com/egoist/mygo/ui"

// THE GATE SHEET (GateSheet.tsx): one surface for 401 identify · 403 seat ·
// 402 pay · open. It draws gateWalk(scene) and nothing else: a step the gate
// never demands is a dashed tick, a cleared step collapses to a receipt band.
// The primary is a pointer act — Enter never fires it; Escape dismisses.

func bandTone(k Ink, variant string) (edge, fill ui.Color) {
	switch variant {
	case "402", "403-credit", "403-seat":
		return k.Gold, k.GoldSoft
	case "403":
		if k.sorbet != nil { // the flat look's seal fill is black under ink words
			return k.Seal, k.Paper2
		}
		return k.Seal, k.SealFill
	case "open":
		return k.Moss, k.Paper
	}
	return k.Rule, k.Paper
}

func gateBand(c *ui.Context, k Ink, variant string, b bandCopy, w float32) {
	edge, fill := bandTone(k, variant)
	ui.Row(c).FillWidth().Gap(10).Padding(8, 10).Background(fill).Border(1, edge).Radius(k.R(3)).Key("band-" + variant + b.Said).Children(func() {
		ui.Text(c, b.Glyph).Font(Sans).FontSize(16).TextColor(k.Ink)
		ui.Column(c).Gap(2).Grow(1).MinWidth(0).Children(func() {
			ui.Text(c, b.Said).Font(Sans).FontSize(13).FontWeight(600).TextColor(k.Ink).Wrap().Width(w - 50)
			if b.Why != "" {
				ui.Text(c, b.Why).Font(Sans).FontSize(12).LineHeight(1.4).TextColor(k.InkSoft).Wrap().Width(w - 50)
			}
		})
	})
}

// safeSeatBand: the seat sentence names facts; a missing one paints the plain refusal.
func safeSeatBand(vars map[string]string) bandCopy {
	if b, threw := tryBand(func() bandCopy { return seatBand(false, vars) }); !threw {
		return b
	}
	return deniedBand(seatDenial, "", vars)
}

func tryBand(fn func() bandCopy) (b bandCopy, threw bool) {
	defer func() {
		if recover() != nil {
			threw = true
		}
	}()
	return fn(), false
}

func (s *Store) gateSheet(c *ui.Context, k Ink, w, h float32, g *importGate) {
	m := g.sheet
	dismiss := func() {
		g.stop()
		m.gate = nil
	}
	scene := g.scene()
	walk := gateWalk(scene)
	vars := g.vars()
	busy := g.busy || m.busy
	gkPanel(c, k, w, h, g.face.Name, dismiss, func(inner float32) {
		gkHead(c, k, g.face.Name, mktN("mkt.gate.agents", g.face.Agents))
		gkBanner(c, k, g.bannerLine(), inner)
		main := func(w float32, body func()) {
			ui.Row(c).FillWidth().MinHeight(200).AlignItems(ui.Start).Children(func() {
				if walk.Kind == "" {
					gkRail(c, k, walk.Steps)
				}
				ui.Column(c).Grow(1).MinWidth(0).Justify(ui.Start).Children(func() { body() })
			})
		}
		var primary string
		var onPrimary func()
		switch walk.Kind {
		case "denied":
			b := deniedBand(walk.Reason, "", vars)
			variant := map[bool]string{true: "403", false: "403-credit"}[walk.Band == "403-credit"]
			main(inner, func() { gkBand(c, k, variant, b, inner-34) })
			primary, onPrimary = b.Action, func() { s.gateRemedy(g, walk.Reason) }
		case "gone", "error":
			key := map[bool]string{true: "mkt.gate.gone.", false: "mkt.gate.error."}[walk.Kind == "gone"]
			b := bandCopy{Glyph: "✕", Said: mkt(key + "title"), Why: mkt(key + "why")}
			main(inner, func() { gkBand(c, k, "403", b, inner-34) })
			primary = mkt("mkt.pay.dismiss")
			onPrimary = dismiss
		default:
			primary, onPrimary = s.gateWalkBody(c, k, g, walk, scene, vars, inner)
		}
		if g.fault != nil {
			gkFault(c, k, *g.fault, inner)
		}
		if m.problem != "" {
			gkFault(c, k, payFault{Voice: "apolog", Title: m.problem}, inner)
		}
		// .tf-foot's spacer is 0 wide: the two buttons sit 16 apart from the left.
		ui.Row(c).FillWidth().Gap(16).AlignItems(ui.Center).Children(func() {
			gkBtn(c, k, mkt("mkt.pay.dismiss"), false, false, dismiss)
			if primary != "" {
				if busy {
					primary = "…"
				}
				gkBtn(c, k, primary, true, busy || onPrimary == nil, onPrimary)
			}
		})
	})
}

// gateWalkBody draws the rail, the bands and the live step's body; it answers the footer's primary.
func (s *Store) gateWalkBody(c *ui.Context, k Ink, g *importGate, walk gateWalkModel, scene gateScene, vars map[string]string, inner float32) (string, func()) {
	var active *walkStep
	for i := range walk.Steps {
		if walk.Steps[i].State == "now" {
			active = &walk.Steps[i]
		}
	}
	ui.Row(c).FillWidth().MinHeight(200).AlignItems(ui.Start).Children(func() {
		gkRail(c, k, walk.Steps)
		ui.Column(c).Grow(1).MinWidth(0).Justify(ui.Start).Children(func() {
			for _, st := range walk.Steps {
				if b := stepBand(st, walk.Door, scene.Pricing, vars); b != nil {
					gkBand(c, k, gkBandClass(st), *b, inner-34)
				}
			}
			if active != nil && active.ID == "identify" && walk.Door == "install" {
				gkHint(c, k, mkt("mkt.auth.custody"), inner-34)
			}
			if active != nil && active.ID == "pay" && scene.Pricing != nil {
				s.payBody(c, k, g, *scene.Pricing, inner-34)
			}
			if walk.Door == "direct" && active != nil && active.ID == "identify" {
				gkFine(c, k, mkt("mkt.gate.warming"))
			}
		})
	})
	return s.gatePrimary(g, walk, scene, vars, active)
}

// gkBandClass is GateSheet.tsx · bandClass.
func gkBandClass(st walkStep) string {
	b := ""
	if st.Band != nil {
		b = *st.Band
	}
	switch b {
	case "401":
		return "401"
	case "403-seat":
		return "403-seat"
	case "402":
		return "402"
	case "open":
		return "open"
	}
	return ""
}

// gatePrimary is primaryFor: the live step's footer action.
func (s *Store) gatePrimary(g *importGate, walk gateWalkModel, scene gateScene, vars map[string]string, active *walkStep) (string, func()) {
	if active == nil {
		return "", nil
	}
	switch active.ID {
	case "identify":
		key := map[bool]string{true: "mkt.auth.action.direct", false: "mkt.auth.action"}[walk.Door == "direct"]
		return mkt(key), func() { s.gateIdentify(g) }
	case "seat":
		return safeSeatBand(vars).Action, func() { s.gateRemedy(g, seatDenial) }
	case "pay":
		if g.card != nil && g.card.mode == "check" {
			return mkt("mkt.pay.card.check"), func() { s.checkAgain(g) }
		}
		if g.card != nil && g.card.mode == "resume" {
			paid := g.card.paid
			return mkt("mkt.pay.card.reopen"), func() { s.openCardPage(g, paid) }
		}
		if scene.Pricing == nil {
			return "", nil
		}
		if g.selected() == nil {
			return mkt("mkt.pay.action.connect"), nil
		}
		t := scene.Pricing.Terms
		return fillCopy(mkt("mkt.pay.action.pay"), map[string]string{"price": t.Price, "asset": t.Asset}), func() { s.gatePay(g) }
	}
	return mkt("mkt.gate.open.action"), func() { s.importPlace(g.sheet, g.settledOn) }
}

// payBody is GateSheet.tsx · PayBody: the terms, then the wallet chips.
func (s *Store) payBody(c *ui.Context, k Ink, g *importGate, p walkPricing, w float32) {
	row := func(key, value string, author bool) {
		gkRow(c, k, mkt(key), value, func() {
			if author {
				gkChip(c, k, mkt("mkt.gate.terms.author"), false, nil)
			}
		})
	}
	gkSec(c, k, mkt("mkt.gate.terms.head"), func() {
		row("mkt.gate.terms.price", p.Terms.Price+" "+p.Terms.Asset, false)
		row("mkt.gate.terms.chain", p.Terms.Chain, false)
		row("mkt.gate.terms.paidto", p.Terms.Author, true)
		if sel := g.selected(); sel != nil {
			if left := remainingClock(sel.Expiry, g.now); left != "" {
				row("mkt.gate.terms.quoteends", fillCopy(mkt("mkt.pay.expires"), map[string]string{"mmss": left}), false)
			}
		}
	})
	chips := g.walletChips()
	selected := ""
	if sel := g.selected(); sel != nil {
		selected = sel.Rail
	}
	gkSec(c, k, mkt("mkt.pay.choose"), func() {
		if len(chips) == 0 {
			gkFine(c, k, mkt("mkt.pay.choose.none"))
			return
		}
		ui.Row(c).FillWidth().Gap(6).Wrap().Padding(4, 0).Children(func() {
			for _, ch := range chips {
				id := ch.ID
				label := ch.Label
				if ch.Icon != "" {
					label = ch.Icon + " " + ch.Label
				}
				gkChip(c, k, label, id == selected, func() {
					g.railID = id
					if g.card == nil {
						g.fault = nil
					}
				})
			}
		})
	})
	gkHint(c, k, mkt("mkt.pay.custody"), w)
}
