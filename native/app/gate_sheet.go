package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// THE GATE SHEET (GateSheet.tsx): one surface for 401 identify · 403 seat ·
// 402 pay · open. It draws gateWalk(scene) and nothing else: a step the gate
// never demands is a dashed tick, a cleared step collapses to a receipt band.
// The primary is a pointer act — Enter never fires it; Escape dismisses.

func bandTone(k Ink, variant string) (edge, fill ui.Color) {
	switch variant {
	case "402", "403-credit", "403-seat":
		return k.Gold, k.GoldSoft
	case "403":
		return k.Seal, k.SealFill
	case "open":
		return k.Moss, k.Paper
	}
	return k.Rule, k.Paper
}

func gateBand(c *ui.Context, k Ink, variant string, b bandCopy, w float32) {
	edge, fill := bandTone(k, variant)
	ui.Row(c).FillWidth().Gap(10).Padding(8, 10).Background(fill).Border(1, edge).Radius(3).Key("band-" + variant + b.Said).Children(func() {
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
	sheetShell(c, k, w, h, 480, g.face.Name, dismiss, func(inner float32) {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, g.face.Name).Font(Mono).FontSize(11).FontWeight(700).LetterSpacing(1.2).TextColor(k.Ink).Grow(1).SingleLine()
			teamChip(c, k, mktN("mkt.gate.agents", g.face.Agents), false, false, nil)
		})
		if line := g.bannerLine(); line != "" {
			ui.Text(c, line).Font(Mono).FontSize(11).TextColor(k.OnGold).Padding(6, 10).Background(k.Gold).Radius(3).FillWidth()
		}
		var primary string
		var onPrimary func()
		switch walk.Kind {
		case "denied":
			b := deniedBand(walk.Reason, "", vars)
			gateBand(c, k, map[bool]string{true: "403-credit", false: "403"}[walk.Band == "403-credit"], b, inner)
			primary, onPrimary = b.Action, func() { s.gateRemedy(g, walk.Reason) }
		case "gone", "error":
			key := map[bool]string{true: "mkt.gate.gone.", false: "mkt.gate.error."}[walk.Kind == "gone"]
			gateBand(c, k, "403", bandCopy{Glyph: "✕", Said: mkt(key + "title"), Why: mkt(key + "why")}, inner)
		default:
			primary, onPrimary = s.gateWalkBody(c, k, g, walk, scene, vars, inner)
		}
		if g.fault != nil {
			col := map[bool]ui.Color{true: k.Seal, false: k.Wait}[g.fault.Voice == "accuse"]
			ui.Column(c).FillWidth().Gap(2).Padding(8).Border(1, col).Radius(3).Label("Payment fault").Children(func() {
				ui.Text(c, g.fault.Title).Font(Sans).FontSize(12).FontWeight(700).TextColor(col).Wrap().Width(inner - 16)
				ui.Text(c, g.fault.Body).Font(Sans).FontSize(12).Italic().TextColor(k.InkSoft).Wrap().Width(inner - 16)
			})
		}
		if m.problem != "" {
			sheetLine(c, k, m.problem, inner, k.Wait)
		}
		ui.Row(c).FillWidth().Gap(6).Children(func() {
			workspaceSheetButton(c, k, mkt("mkt.pay.dismiss"), false, false, dismiss)
			ui.Spacer(c)
			if primary != "" {
				if busy {
					primary = "…"
				}
				workspaceSheetButton(c, k, primary, true, busy || onPrimary == nil, onPrimary)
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
	ui.Row(c).FillWidth().Gap(10).Children(func() {
		ui.Column(c).Gap(4).AlignItems(ui.Center).Children(func() {
			for i, st := range walk.Steps {
				tick := ui.Box(c).Size(12, 12).Radius(6).Border(1.5, k.Ink).Key("tick-" + st.ID).Label(st.ID + " " + st.State)
				switch st.State {
				case "done":
					tick.Background(k.Moss)
				case "now":
					tick.Background(k.Gold)
				case "skip":
					tick.Opacity(.35)
				}
				if i < len(walk.Steps)-1 {
					ui.Box(c).Size(1.5, 18).Background(k.Hair2)
				}
			}
		})
		ui.Column(c).Grow(1).MinWidth(0).Gap(8).Children(func() {
			for _, st := range walk.Steps {
				if b := stepBand(st, walk.Door, scene.Pricing, vars); b != nil {
					gateBand(c, k, *st.Band, *b, inner-24)
				}
			}
			if active != nil && active.ID == "identify" && walk.Door == "install" {
				sheetLine(c, k, mkt("mkt.auth.custody"), inner-24, k.Muted)
			}
			if active != nil && active.ID == "pay" && scene.Pricing != nil {
				s.payBody(c, k, g, *scene.Pricing, inner-24)
			}
			if walk.Door == "direct" && active != nil && active.ID == "identify" {
				sheetLine(c, k, mkt("mkt.gate.warming"), inner-24, k.Muted)
			}
		})
	})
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
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, mkt(key)).Font(Mono).FontSize(10).TextColor(k.Muted).Width(90)
			ui.Text(c, value).Font(Mono).FontSize(11).TextColor(k.Ink).Grow(1).SingleLine()
			if author {
				teamChip(c, k, mkt("mkt.gate.terms.author"), false, false, nil)
			}
		})
	}
	sheetLabel(c, k, mkt("mkt.gate.terms.head"))
	row("mkt.gate.terms.price", p.Terms.Price+" "+p.Terms.Asset, false)
	row("mkt.gate.terms.chain", p.Terms.Chain, false)
	row("mkt.gate.terms.paidto", p.Terms.Author, true)
	if sel := g.selected(); sel != nil {
		if left := remainingClock(sel.Expiry, g.now); left != "" {
			row("mkt.gate.terms.quoteends", fillCopy(mkt("mkt.pay.expires"), map[string]string{"mmss": left}), false)
		}
	}
	sheetLabel(c, k, strings.ToUpper(mkt("mkt.pay.choose")))
	chips := g.walletChips()
	if len(chips) == 0 {
		sheetLine(c, k, mkt("mkt.pay.choose.none"), w, k.Muted)
	}
	selected := ""
	if sel := g.selected(); sel != nil {
		selected = sel.Rail
	}
	ui.Row(c).FillWidth().Gap(6).Wrap().Children(func() {
		for _, ch := range chips {
			id := ch.ID
			teamChip(c, k, ch.Icon+" "+ch.Label, id == selected, false, func() {
				g.railID = id
				if g.card == nil {
					g.fault = nil
				}
			})
		}
	})
	sheetLine(c, k, mkt("mkt.pay.custody"), w, k.Muted)
}
