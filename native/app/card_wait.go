package app

import (
	"fmt"
	"math"
	"regexp"
	"strings"
	"unicode/utf16"
)

// The import gate's pure half: card-wait.ts (waiting on one card payment),
// import-gate-remedy.ts (where a refusal goes, what a payment fault says, the
// terms and facts a sentence names) and shared/x402-terms.ts · x402KeySays.

// serveRail is api.ts · ServeRail.
type serveRail struct {
	Rail   string  `json:"rail"`
	Price  string  `json:"price"`
	Asset  string  `json:"asset"`
	Chain  string  `json:"chain"`
	PayTo  string  `json:"payTo,omitempty"`
	Expiry float64 `json:"expiry"`
	Shown  string  `json:"shown,omitempty"`
}

// servePhase is api.ts · ServePhase.
type servePhase struct {
	Kind      string      `json:"kind"`
	Rails     []serveRail `json:"rails,omitempty"`
	Reason    string      `json:"reason,omitempty"`
	Retryable bool        `json:"retryable,omitempty"`
	Status    int         `json:"status,omitempty"`
}

// payFault is GateSheet.tsx · PayFault.
type payFault struct {
	Voice string `json:"voice"`
	Title string `json:"title"`
	Body  string `json:"body"`
}

// settleAnswer is card-wait.ts · SettleAnswer.
type settleAnswer struct {
	OK       bool       `json:"ok"`
	Phase    servePhase `json:"phase"`
	Standing *bool      `json:"standing,omitempty"`
	Reason   string     `json:"reason,omitempty"`
	Detail   *string    `json:"detail,omitempty"`
}

type cardWait struct {
	Session   string  `json:"session"`
	StartedAt float64 `json:"startedAt"`
}

type cardStep struct {
	Kind  string    `json:"kind"`
	Fault *payFault `json:"fault"`
}

const (
	cardPollMS       = 3000
	checkoutTTLSecs  = 30 * 60 // shared/stripe-checkout.ts · CHECKOUT_TTL_SECONDS
	cardSessionLife  = 2 * checkoutTTLSecs * 1000
	budgetRetryMS    = 15 * 60 * 1000
	cardResumeTitle  = "mkt.pay.card.resume.title"
	unverifiableHead = "mkt.pay.error.unverifiable.title"
	unverifiableBody = "mkt.pay.error.unverifiable.body"
)

func apology(title, body string) *payFault { return &payFault{"apolog", title, body} }

func unconfirmed(title string) *payFault { return apology(title, mkt("mkt.pay.card.unconfirmed.body")) }

func uncheckable() *payFault { return apology(mkt(unverifiableHead), mkt(unverifiableBody)) }

func lifeOver(w cardWait, now float64) bool { return now-w.StartedAt >= cardSessionLife }

// cardRead is card-wait.ts · read: "open" | "unpaid" | "uncheckable" | a fault.
func cardRead(answer settleAnswer, vars map[string]string) (string, *payFault) {
	if !answer.OK {
		return "", settleRefusalFault(answer.Reason, answer.Detail)
	}
	switch p := answer.Phase; p.Kind {
	case "open":
		return "open", nil
	case "denied":
		if p.Reason == "payment_invalid" {
			return "unpaid", nil
		}
		if p.Reason == "payment_unverifiable" {
			return "uncheckable", nil
		}
		return "", unconfirmed(denialCopyLenient(p.Reason, "", vars).Said)
	case "gone":
		return "", unconfirmed(mkt("mkt.gate.gone.title"))
	}
	return "", unconfirmed(mkt("mkt.gate.error.title"))
}

func cardHeldFault(phase servePhase, vars map[string]string) *payFault {
	if phase.Kind == "pay" || phase.Kind == "open" {
		return nil
	}
	if phase.Kind == "identify" {
		return apology(mkt(cardResumeTitle), mkt("mkt.pay.card.signin.body"))
	}
	_, fault := cardRead(settleAnswer{OK: true, Phase: phase}, vars)
	return fault
}

func endedFault() *payFault {
	return apology(mkt("mkt.pay.card.ended.title"), mkt("mkt.pay.card.ended.body"))
}

func cardPollStep(answer settleAnswer, w cardWait, now float64, vars map[string]string) cardStep {
	reading, fault := cardRead(answer, vars)
	if reading == "open" {
		return cardStep{Kind: "open"}
	}
	if fault != nil {
		return cardStep{"stopped", fault}
	}
	if lifeOver(w, now) {
		return cardStep{"ended", endedFault()}
	}
	if reading == "uncheckable" {
		return cardStep{"waiting", uncheckable()}
	}
	return cardStep{Kind: "waiting"}
}

func cardCheckStep(answer settleAnswer, w cardWait, now float64, vars map[string]string) cardStep {
	reading, fault := cardRead(answer, vars)
	if reading == "open" {
		return cardStep{Kind: "open"}
	}
	if fault != nil {
		return cardStep{"stopped", fault}
	}
	if reading == "uncheckable" {
		return cardStep{"stopped", uncheckable()}
	}
	over := lifeOver(w, now)
	if answer.OK && answer.Standing != nil {
		over = !*answer.Standing
	}
	if !over {
		if lifeOver(w, now) {
			return cardStep{"ended", endedFault()}
		}
		return cardStep{Kind: "waiting"}
	}
	return cardStep{"expired", apology(mkt("mkt.pay.card.expired.title"), mkt("mkt.pay.card.expired.body"))}
}

// ── import-gate-remedy.ts ──

// remedyFor: "buy" (a seat, or a refunded one again) or "retry".
func remedyFor(reason, door string) string {
	if (reason == seatDenial || reason == "refunded") && door == "install" {
		return "buy"
	}
	return "retry"
}

func settleRefusalFault(reason string, detail *string) *payFault {
	switch reason {
	case "terms-changed":
		return apology(mkt("mkt.pay.error.changed.title"), mkt("mkt.pay.error.changed.body"))
	case "card-in-flight":
		return apology(mkt(cardResumeTitle), mkt("mkt.pay.card.unconfirmed.body"))
	}
	body := mkt(unverifiableBody)
	if detail != nil {
		body = *detail
	}
	return apology(mkt(unverifiableHead), body)
}

var x402Amount = regexp.MustCompile(`^[1-9]\d{0,29}$`)

// decimalOf is x402-terms.ts · decimalOf: atomic USDC (6 places) to decimal.
func decimalOf(atomic string) string {
	digits := atomic
	for len(digits) < 7 {
		digits = "0" + digits
	}
	whole, fraction := digits[:len(digits)-6], strings.TrimRight(digits[len(digits)-6:], "0")
	if fraction != "" {
		return whole + "." + fraction
	}
	return whole
}

func x402KeySays(key string) (price, network string, ok bool) {
	parts := strings.Split(key, "|")
	if len(parts) != 9 || parts[0] != "x402-terms/1" || !x402Amount.MatchString(parts[3]) {
		return "", "", false
	}
	return decimalOf(parts[3]), parts[1], true
}

// displayedTermsKey: the key the PAY press vouches for, or "" for none.
func displayedTermsKey(rail *serveRail) string {
	if rail == nil || rail.Rail != "x402" {
		return ""
	}
	price, network, ok := x402KeySays(rail.Shown)
	if ok && price == rail.Price && network == rail.Chain {
		return rail.Shown
	}
	return ""
}

// serveFace is api.ts · ServeFacePreview.
type serveFace struct {
	Name         string   `json:"name"`
	ServiceID    string   `json:"serviceId"`
	Slug         string   `json:"slug"`
	Door         string   `json:"door"`
	Access       string   `json:"access"`
	PriceUSD     *string  `json:"priceUsd,omitempty"`
	Version      int      `json:"version"`
	Agents       int      `json:"agents"`
	PaymentRails []string `json:"paymentRails"`
}

func (f serveFace) price() string {
	if f.PriceUSD == nil {
		return ""
	}
	return *f.PriceUSD
}

// gateFacts is import-gate-remedy.ts · GateFacts ("" for null).
type gateFacts struct {
	Door, Team, Owner, Account, Seat string
	HasSeat                          bool
}

func walkPricingOf(face serveFace, selected *serveRail, owner string) *walkPricing {
	if owner == "" {
		owner = face.Slug
	}
	author := "@" + owner
	if selected != nil {
		return &walkPricing{Model: "one-time", Terms: walkTerms{selected.Price, selected.Asset, selected.Chain, author, selected.Expiry}}
	}
	if face.Access != "paid" {
		return nil
	}
	return &walkPricing{Model: "one-time", Terms: walkTerms{Price: face.price(), Asset: "USD", Author: author}}
}

func deniedVarsFor(face serveFace, facts gateFacts) map[string]string {
	team := face.Slug
	if facts.Team != "" {
		if parts := strings.Split(facts.Team, "/"); len(parts) > 1 {
			team = parts[1]
		}
	}
	owner := facts.Owner
	if owner == "" {
		owner = face.Slug
	}
	price := ""
	if face.PriceUSD != nil {
		price = "$" + *face.PriceUSD
	}
	return map[string]string{"presetName": face.Name, "author": "@" + owner, "handle": facts.Account, "owner": owner, "team": team, "price": price}
}

// remainingClock is ImportGate.tsx · remaining: m:ss until expiry, or "" when it has no clock.
func remainingClock(expiry, now float64) string {
	if math.IsNaN(expiry) || math.IsInf(expiry, 0) || expiry <= 0 {
		return ""
	}
	left := int64(math.Max(0, math.Floor((expiry-now)/1000)))
	return fmt.Sprintf("%d:%02d", left/60, left%60)
}

// shortAddress is ImportGate.tsx · shortAddress (UTF-16 units, as slice() counts).
func shortAddress(address string) string {
	u := utf16.Encode([]rune(address))
	head := u[:min(6, len(u))]
	tail := u[max(0, len(u)-4):]
	return string(utf16.Decode(head)) + "…" + string(utf16.Decode(tail))
}
