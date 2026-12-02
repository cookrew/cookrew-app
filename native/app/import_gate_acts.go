package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The gate's presses (ImportGate.tsx): the card's look and CHECK AGAIN, PAY,
// REOPEN CARD PAGE, identify, a refusal's remedy — and the scene it paints.

func (s *Store) actOnCard(g *importGate, state *cardState, step cardStep) {
	switch step.Kind {
	case "open":
		g.card, g.busy, g.fault = nil, false, nil
		paid := state.paid
		paid.Rail = "stripe"
		g.settledOn = &paid
		g.phase = &servePhase{Kind: "open"}
	case "waiting":
		if state.mode == "resume" {
			return
		}
		g.busy, g.fault = true, step.Fault
		state.mode = "waiting"
	case "ended", "stopped":
		state.mode = "check"
		g.busy, g.fault = false, step.Fault
	case "expired":
		g.card, g.busy, g.fault = nil, false, step.Fault
	}
}

func (s *Store) lookAtCard(g *importGate, decide func(settleAnswer, cardWait, float64, map[string]string) cardStep, unreachable func()) {
	state := g.card
	if state == nil || g.looking {
		return
	}
	g.looking = true
	serve := s.src.(source.Serve)
	wait := state.wait
	later(s, time.Minute, func(ctx context.Context) (json.RawMessage, error) {
		return serve.ServeSettle(ctx, g.link, "stripe", wait.Session, "")
	}, func(raw json.RawMessage, err error) {
		g.looking = false
		if g.alive.Err() != nil || g.card == nil || g.card.wait != wait {
			return
		}
		if err != nil {
			unreachable()
			return
		}
		var a settleAnswer
		json.Unmarshal(raw, &a)
		s.actOnCard(g, g.card, decide(a, wait, nowMS(), g.vars()))
	})
}

func (s *Store) checkAgain(g *importGate) {
	if g.card == nil {
		return
	}
	if !g.onPayStep() {
		s.runGate(g, "")
		return
	}
	g.busy, g.fault = true, nil
	s.lookAtCard(g, cardCheckStep, func() {
		g.busy = false
		g.fault = uncheckable()
	})
}

func (s *Store) gatePay(g *importGate) {
	if g.card != nil {
		s.checkAgain(g)
		return
	}
	sel := g.selected()
	if sel == nil {
		return
	}
	g.fault, g.busy = nil, true
	if sel.Rail == "stripe" {
		s.openCardPage(g, source.Paid{Price: sel.Price, Asset: sel.Asset})
		return
	}
	if g.wallet == "" {
		g.busy = false
		g.fault = apology(mkt("mkt.pay.error.nowallet.title"), mkt("mkt.pay.error.nowallet.body"))
		return
	}
	serve := s.src.(source.Serve)
	chosen := *sel
	shown := displayedTermsKey(&chosen)
	later(s, time.Minute, func(ctx context.Context) (json.RawMessage, error) {
		return serve.ServeSettle(ctx, g.link, "x402", "", shown)
	}, func(raw json.RawMessage, err error) {
		g.busy = false
		if err != nil || g.alive.Err() != nil {
			return
		}
		var a struct {
			settleAnswer
			Card *cardFlight `json:"card"`
		}
		json.Unmarshal(raw, &a)
		if a.OK {
			if a.Phase.Kind == "open" {
				g.settledOn = &source.Paid{Price: chosen.Price, Asset: chosen.Asset, Rail: "x402"}
			}
			g.applyPhase(a.Phase)
			return
		}
		if a.Card != nil {
			g.card = &cardState{cardWait{a.Card.Session, a.Card.StartedAt}, source.Paid{Price: a.Card.Price, Asset: "USD"}, "check"}
		}
		g.fault = settleRefusalFault(a.Reason, a.Detail)
	})
}

func (g *importGate) applyPhase(next servePhase) {
	g.phase = &next
	if next.Kind == "pay" {
		g.quoted = next.Rails
	}
	if next.Kind == "denied" {
		switch next.Reason {
		case "payment_invalid":
			g.fault = &payFault{"accuse", mkt("mkt.pay.error.invalid.title"), mkt("mkt.pay.error.invalid.body")}
		case "payment_unverifiable":
			g.fault = uncheckable()
		}
	}
}

// gateIdentify: SIGN IN opens the account sheet over this one; CONNECT asks again.
func (s *Store) gateIdentify(g *importGate) {
	if _, ok := s.src.(source.AccountOwner); g.facts.Door == "direct" || !ok {
		s.runGate(g, "")
		return
	}
	s.openAccount()
}

func (s *Store) gateRemedy(g *importGate, reason string) {
	intent := ""
	if remedyFor(reason, g.facts.Door) == "buy" {
		intent = "buy"
	}
	s.runGate(g, intent)
}

// gateScenePhase is ImportGate.tsx · gatePhase: a card in flight keeps the pay step.
func (g *importGate) gateScenePhase() gatePhase {
	p := g.phase
	if p == nil {
		return gatePhase{Kind: "identify"}
	}
	switch p.Kind {
	case "identify", "open", "pay":
		return gatePhase{Kind: p.Kind}
	case "denied":
		if p.Reason == "payment_invalid" || p.Reason == "payment_unverifiable" || g.card != nil {
			return gatePhase{Kind: "pay"}
		}
		return gatePhase{Kind: "denied", Reason: p.Reason, Retryable: p.Retryable}
	}
	if g.card != nil {
		return gatePhase{Kind: "pay"}
	}
	return gatePhase{Kind: p.Kind, Status: p.Status}
}

func (g *importGate) scene() gateScene {
	return gateScene{Door: g.facts.Door, Phase: g.gateScenePhase(), Pricing: walkPricingOf(g.face, g.selected(), g.facts.Owner),
		Buying: g.facts.Door == "install" && !g.facts.HasSeat}
}

// bannerLine: the price line, else who this Mac is at the door.
func (g *importGate) bannerLine() string {
	if sel := g.selected(); sel != nil {
		owner := g.facts.Owner
		if owner == "" {
			owner = g.face.Slug
		}
		return sel.Price + " " + sel.Asset + " · " + fillCopy(mkt("mkt.pay.destination"), map[string]string{"author": "@" + owner})
	}
	if g.facts.Account != "" {
		return "You are @" + g.facts.Account
	}
	return ""
}

// walletChips: the chip row IS the rail choice.
func (g *importGate) walletChips() []walletChoice {
	var out []walletChoice
	for _, r := range g.rails() {
		if r.Rail == "stripe" {
			out = append(out, walletChoice{"stripe", mkt("mkt.pay.rail.card"), "▭"})
			continue
		}
		label := mkt("mkt.pay.rail.usdc.nowallet")
		if g.wallet != "" {
			label = fillCopy(mkt("mkt.pay.rail.usdc"), map[string]string{"wallet": shortAddress(g.wallet)})
		}
		out = append(out, walletChoice{"x402", label, "◈"})
	}
	return out
}

type walletChoice struct{ ID, Label, Icon string }
