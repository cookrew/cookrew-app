package app

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// THE IMPORT, through the one Gate Sheet (ImportGate.tsx): ask the door what
// it wants, offer the rails it advertises, carry out the payment on the one
// chosen, and repaint the sheet with what came back. One card session is
// waited on until its life is over (card_wait.go); a new one is started only
// after the door says the old one went unpaid.

type cardFlight struct {
	Session   string  `json:"session"`
	URL       string  `json:"url"`
	StartedAt float64 `json:"startedAt"`
	Price     string  `json:"price"`
}

type cardState struct {
	wait cardWait
	paid source.Paid
	mode string // waiting | check | resume
}

type gateAnswer struct {
	OK      bool                      `json:"ok"`
	Door    string                    `json:"door"`
	Phase   servePhase                `json:"phase"`
	Wallet  *struct{ Address string } `json:"wallet"`
	Team    *string                   `json:"team"`
	Owner   *string                   `json:"owner"`
	Account *string                   `json:"account"`
	Seat    *string                   `json:"seat"`
	Card    *cardFlight               `json:"card"`
	Settled *source.Paid              `json:"settled"`
	Reason  string                    `json:"reason"`
	Detail  *string                   `json:"detail"`
}

type importGate struct {
	sheet     *importSheet
	link      string
	face      serveFace
	phase     *servePhase
	facts     gateFacts
	wallet    string
	railID    string
	busy      bool
	fault     *payFault
	now       float64
	settledOn *source.Paid
	quoted    []serveRail
	card      *cardState
	looking   bool
	alive     context.Context
	stop      context.CancelFunc
}

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func nowMS() float64 { return float64(time.Now().UnixMilli()) }

func (s *Store) openImportGate(m *importSheet) {
	ctx, cancel := context.WithCancel(s.ctx)
	g := &importGate{sheet: m, link: jsTrim(m.link), face: *m.preview, busy: true, now: nowMS(), alive: ctx, stop: cancel, facts: gateFacts{Door: "install"}}
	m.gate = g
	s.runGate(g, "")
	// The quote's own clock, and the card's three-second look while it is waited on.
	go func() {
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for n := 1; ; n++ {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				s.update(func() {
					g.now = nowMS()
					if n%(cardPollMS/1000) == 0 && g.card != nil && (g.card.mode == "waiting" || g.card.mode == "resume") {
						s.lookAtCard(g, cardPollStep, func() {})
					}
				})
			}
		}
	}()
}

func (g *importGate) vars() map[string]string { return deniedVarsFor(g.face, g.facts) }

func (s *Store) runGate(g *importGate, intent string) {
	serve := s.src.(source.Serve)
	g.busy, g.fault = true, nil
	later(s, time.Minute, func(ctx context.Context) (json.RawMessage, error) { return serve.ServeGate(ctx, g.link, intent) },
		func(raw json.RawMessage, err error) {
			if g.alive.Err() != nil {
				return
			}
			if err != nil {
				g.busy = false
				g.phase = &servePhase{Kind: "error"}
				return
			}
			var a gateAnswer
			json.Unmarshal(raw, &a)
			s.applyGate(g, a)
		})
}

func (s *Store) applyGate(g *importGate, a gateAnswer) {
	g.busy = false
	phase := servePhase{Kind: "error"}
	if a.OK {
		phase = a.Phase
	}
	g.phase = &phase
	if a.OK {
		g.quoted = nil
		if a.Phase.Kind == "pay" {
			g.quoted = a.Phase.Rails
		}
		if a.Settled != nil {
			g.settledOn = a.Settled
		}
		g.wallet = ""
		if a.Wallet != nil {
			g.wallet = a.Wallet.Address
		}
		g.facts = gateFacts{Door: a.Door, Team: str(a.Team), Owner: str(a.Owner), Account: str(a.Account), Seat: str(a.Seat), HasSeat: a.Seat != nil}
		if phase.Kind == "denied" && phase.Reason == "budget" {
			time.AfterFunc(budgetRetryMS*time.Millisecond, func() {
				s.update(func() {
					if g.alive.Err() == nil && g.phase == &phase {
						s.runGate(g, "")
					}
				})
			})
		}
	}
	if a.Card == nil {
		g.card = nil
		if !a.OK {
			body := mkt(unverifiableBody)
			if a.Detail != nil {
				body = *a.Detail
			}
			g.fault = apology(mkt(unverifiableHead), body)
		}
		return
	}
	same := g.card != nil && g.card.wait.Session == a.Card.Session
	if same && g.card.mode == "waiting" {
		g.busy = true
		return
	}
	refused := cardHeldFault(phase, g.vars())
	wait := cardWait{a.Card.Session, a.Card.StartedAt}
	if same {
		wait = g.card.wait
	}
	mode := "resume"
	if refused != nil {
		mode = "check"
	}
	g.card = &cardState{wait, source.Paid{Price: a.Card.Price, Asset: "USD"}, mode}
	if refused == nil {
		refused = apology(mkt(cardResumeTitle), mkt("mkt.pay.card.resume.body"))
	}
	g.fault = refused
}

// gateAccountChanged: a listed door is asked again when the account changes
// (main says so); while a card is waited on, only a different person stops it.
func (s *Store) gateAccountChanged() {
	m := s.teams.imp
	if m == nil || m.gate == nil || m.gate.facts.Door != "install" {
		return
	}
	g := m.gate
	if g.card == nil {
		s.runGate(g, "")
		return
	}
	serve := s.src.(source.Serve)
	later(s, time.Minute, func(ctx context.Context) (json.RawMessage, error) { return serve.ServeGate(ctx, g.link, "") },
		func(raw json.RawMessage, err error) {
			if err != nil || g.alive.Err() != nil {
				return
			}
			var a gateAnswer
			json.Unmarshal(raw, &a)
			samePerson := a.OK && str(a.Account) == g.facts.Account
			if samePerson && g.card != nil && g.card.mode == "waiting" {
				return
			}
			if !samePerson {
				g.card, g.fault = nil, nil
			}
			s.applyGate(g, a)
		})
}

// onPayStep: the rails outlive a refused payment, shown on the pay step.
func (g *importGate) onPayStep() bool {
	p := g.phase
	return p != nil && (p.Kind == "pay" || (p.Kind == "denied" && (p.Reason == "payment_invalid" || p.Reason == "payment_unverifiable")))
}

func (g *importGate) rails() []serveRail {
	if g.onPayStep() {
		return g.quoted
	}
	return nil
}

func (g *importGate) selected() *serveRail {
	rails := g.rails()
	for i := range rails {
		if rails[i].Rail == g.railID {
			return &rails[i]
		}
	}
	if len(rails) > 0 {
		return &rails[0]
	}
	return nil
}

// stripeCheckoutPage is the one page a card payment may open, as it is opened: Stripe's
// hosted Checkout over https, the host exactly, no credentials and no port
// (shared/stripe-checkout.ts · isStripeCheckoutUrl). The address comes from a door the
// buyer has no reason to trust, and the system launches whatever handles the scheme it is
// handed: "contains the right words" is no check. What is opened is the parsed address
// written back out, so what was checked is what is opened.
func stripeCheckoutPage(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil || strings.TrimSpace(raw) != raw || u.Scheme != "https" || u.Host != "checkout.stripe.com" || u.User != nil || u.Opaque != "" {
		return "", false
	}
	return u.String(), true
}

// openCardPage starts a card payment and opens Stripe's page where the person is: on this
// device, whichever it is. The machine answers the page's address and opens nothing itself
// (POST /api/serve/checkout), at its own window as for a phone. While the window asked a
// channel of its own, main opened the page for it and the window opened none; asked through
// the route, the page of a payment started at the machine's own window was opened by nobody.
func (s *Store) openCardPage(g *importGate, paid source.Paid) {
	serve := s.src.(source.Serve)
	g.busy = true
	later(s, time.Minute, func(ctx context.Context) (json.RawMessage, error) { return serve.ServeCheckout(ctx, g.link) },
		func(raw json.RawMessage, err error) {
			if g.alive.Err() != nil {
				return
			}
			var r struct {
				OK        bool     `json:"ok"`
				Session   string   `json:"session"`
				URL       string   `json:"url"`
				StartedAt *float64 `json:"startedAt"`
				Detail    *string  `json:"detail"`
			}
			if err == nil {
				json.Unmarshal(raw, &r)
			}
			page, stripes := stripeCheckoutPage(r.URL)
			if err != nil || !r.OK || !stripes {
				g.busy = false
				g.fault = settleRefusalFault("", r.Detail)
				return
			}
			externalOpener(page)
			g.fault = nil
			started := nowMS()
			if r.StartedAt != nil {
				started = *r.StartedAt
			}
			g.card = &cardState{cardWait{r.Session, started}, paid, "waiting"}
		})
}
