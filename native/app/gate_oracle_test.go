package app

import (
	"fmt"
	"math/rand/v2"
	"sort"
	"strings"
	"testing"
)

func pick[T any](r *rand.Rand, xs []T) T { return xs[r.IntN(len(xs))] }

func denialReasons() []string {
	mkt("mkt.gate.agents")
	seen := map[string]bool{}
	for k := range mktTable {
		if rest, ok := strings.CutPrefix(k, "MKT_DENIED_REASONS.mkt.denied."); ok {
			seen[strings.TrimSuffix(strings.TrimSuffix(strings.TrimSuffix(rest, ".title"), ".body"), ".action")] = true
		}
	}
	var out []string
	for k := range seen {
		out = append(out, k)
	}
	sort.Strings(out)
	return append(out, "unknown_reason", "payment_invalid", "payment_unverifiable", "refunded", "budget")
}

func randVars(r *rand.Rand) map[string]string {
	vars := map[string]string{}
	for _, k := range []string{"presetName", "author", "handle", "owner", "team", "price", "n", "deviceList", "date", "range"} {
		if r.IntN(3) > 0 {
			vars[k] = pick(r, awkward)
		}
	}
	return vars
}

func randPricing(r *rand.Rand) *walkPricing {
	if r.IntN(3) == 0 {
		return nil
	}
	return &walkPricing{Model: pick(r, []string{"one-time", "per-call"}), Terms: walkTerms{
		Price: pick(r, []string{"5", "0.25", "12"}), Asset: pick(r, []string{"USD", "USDC"}), Chain: pick(r, []string{"base", "Stripe", ""}),
		Author: "@" + pick(r, awkward), Expiry: float64(r.IntN(3) * 1000)}}
}

func randPhase(r *rand.Rand, reasons []string) servePhase {
	switch r.IntN(6) {
	case 0:
		return servePhase{Kind: "identify"}
	case 1:
		return servePhase{Kind: "open"}
	case 2:
		return servePhase{Kind: "pay"}
	case 3:
		return servePhase{Kind: "denied", Reason: pick(r, reasons), Retryable: r.IntN(2) == 0}
	case 4:
		return servePhase{Kind: "gone"}
	}
	return servePhase{Kind: "error", Status: pick(r, []int{0, 500, 502})}
}

func TestGateWalkMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(12, 1))
	reasons := denialReasons()
	var cases []teamsCase
	for i := 0; i < 600; i++ {
		p := randPhase(r, reasons)
		scene := gateScene{Door: pick(r, []string{"install", "direct"}), Phase: gatePhase{p.Kind, p.Reason, p.Retryable, p.Status}, Pricing: randPricing(r), Buying: r.IntN(2) == 0}
		cases = append(cases, teamsCase{call: oracleCall{"gateWalk", []any{scene}}, ours: gateWalk(scene)})
	}
	for _, door := range []string{"install", "direct"} {
		for _, done := range []bool{false, true} {
			cases = append(cases, teamsCase{call: oracleCall{"identifyBand", []any{door, done}}, ours: identifyBand(door, done)})
		}
		cases = append(cases, teamsCase{call: oracleCall{"openBand", []any{door}}, ours: openBand(door)})
	}
	for i := 0; i < 300; i++ {
		vars, done := randVars(r), r.IntN(3) == 0
		out, threw := tryCall(func() bandCopy { return seatBand(done, vars) })
		cases = append(cases, teamsCase{call: oracleCall{"seatBand", []any{done, vars}}, ours: out, throws: threw})
		if p := randPricing(r); p != nil {
			cases = append(cases, teamsCase{call: oracleCall{"payBand", []any{p}}, ours: payBand(*p)})
		}
	}
	for _, reason := range reasons {
		for i := 0; i < 8; i++ {
			vars := randVars(r)
			remedy, arg := "", any(nil)
			if r.IntN(2) == 0 {
				remedy = pick(r, []string{"https://cookrew.dev/x", "top-up", ""})
				arg = remedy
			}
			cases = append(cases, teamsCase{call: oracleCall{"deniedBand", []any{reason, arg, vars}}, ours: deniedBand(reason, remedy, vars)})
		}
	}
	checkTeams(t, cases)
}

func TestImportGateLogicMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(12, 2))
	reasons := denialReasons()
	var cases []teamsCase
	for i := 0; i < 800; i++ {
		var a settleAnswer
		if r.IntN(4) == 0 {
			a = settleAnswer{Reason: pick(r, []string{"terms-changed", "card-in-flight", "unavailable", "中文"})}
			if r.IntN(2) == 0 {
				a.Detail = strp(pick(r, awkward))
			}
		} else {
			a = settleAnswer{OK: true, Phase: randPhase(r, reasons)}
			if r.IntN(2) == 0 {
				b := r.IntN(2) == 0
				a.Standing = &b
			}
		}
		w := cardWait{Session: "cs_" + fmt.Sprint(i), StartedAt: 1e12}
		now := 1e12 + float64(r.IntN(4))*float64(cardSessionLife)/2 - 1
		vars := randVars(r)
		cases = append(cases,
			teamsCase{call: oracleCall{"cardPollStep", []any{a, w, now, vars}}, ours: cardPollStep(a, w, now, vars)},
			teamsCase{call: oracleCall{"cardCheckStep", []any{a, w, now, vars}}, ours: cardCheckStep(a, w, now, vars)},
			teamsCase{call: oracleCall{"cardHeldFault", []any{a.Phase, vars}}, ours: cardHeldFault(a.Phase, vars)},
		)
		if a.Phase.Kind == "" {
			cases = cases[:len(cases)-1]
		}
	}
	type kind struct {
		Kind string `json:"kind"`
	}
	for _, reason := range reasons {
		for _, door := range []string{"install", "direct"} {
			cases = append(cases, teamsCase{call: oracleCall{"remedyFor", []any{reason, door}}, ours: kind{remedyFor(reason, door)}})
		}
	}
	for _, reason := range []string{"terms-changed", "card-in-flight", "other"} {
		for _, d := range []*string{nil, strp("İ said no 🙅")} {
			ref := map[string]any{"reason": reason}
			if d != nil {
				ref["detail"] = *d
			}
			cases = append(cases, teamsCase{call: oracleCall{"settleRefusalFault", []any{ref}}, ours: *settleRefusalFault(reason, d)})
		}
	}
	for i := 0; i < 400; i++ {
		amount := pick(r, []string{"5000000", "250000", "1", "0", "01", "123456789012"})
		net := pick(r, []string{"base", "base-sepolia"})
		shown := strings.Join([]string{pick(r, []string{"x402-terms/1", "x402-terms/2"}), net, "8453", amount, "0xab", "0xcd", "60", "USDC", "2"}, "|")
		if r.IntN(5) == 0 {
			shown = pick(r, awkward)
		}
		price, _, _ := x402KeySays(shown)
		if r.IntN(3) == 0 {
			price = "5"
		}
		rail := &serveRail{Rail: pick(r, []string{"x402", "stripe"}), Price: price, Asset: "USDC", Chain: pick(r, []string{net, "base"}), Expiry: float64(r.IntN(3)) * 1e12, Shown: shown}
		cases = append(cases, teamsCase{call: oracleCall{"displayedTermsKey", []any{rail}}, ours: displayedTermsKey(rail)})

		face := serveFace{Name: pick(r, awkward), Slug: pick(r, []string{"bob", "İlkay", "团队"}), Access: pick(r, []string{"paid", "account"}), Agents: r.IntN(5)}
		if r.IntN(2) == 0 {
			face.PriceUSD = strp(pick(r, []string{"5", "0.5"}))
		}
		var sel *serveRail
		if r.IntN(2) == 0 {
			sel = rail
		}
		var owner any
		ownerS := ""
		if r.IntN(2) == 0 {
			ownerS = pick(r, []string{"alice", "Ünï"})
			owner = ownerS
		}
		cases = append(cases, teamsCase{call: oracleCall{"walkPricing", []any{face, sel, owner}}, ours: walkPricingOf(face, sel, ownerS)})
		facts := gateFacts{Owner: ownerS, Team: pick(r, []string{"", "@bob/research", "solo", "@中/文/x"}), Account: pick(r, []string{"", "me", "İ"})}
		factsJS := map[string]any{"team": nilIfEmpty(facts.Team), "owner": owner, "account": nilIfEmpty(facts.Account)}
		cases = append(cases, teamsCase{call: oracleCall{"deniedVarsFor", []any{face, factsJS}}, ours: deniedVarsFor(face, facts)})
		expiry, now := float64(r.IntN(4))*1e5, float64(r.IntN(3))*4e4
		cases = append(cases, teamsCase{call: oracleCall{"remaining", []any{expiry, now}}, ours: remainingClock(expiry, now)})
		addr := pick(r, []string{"0x1234567890abcdef", "abc", "😀😀😀😀😀😀😀", "İİİİİİİİİİİ"})
		cases = append(cases, teamsCase{call: oracleCall{"shortAddress", []any{addr}}, ours: shortAddress(addr)})
	}
	checkTeams(t, cases)
}

func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}
