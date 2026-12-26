package app

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The one page a card payment may open is the rule every opener holds
// (shared/stripe-checkout.ts): the addresses a hostile door might hand back are the list the
// daemon's own tests read, tests/fixtures/checkout-urls.json.
func TestStripeCheckoutPageIsTheOnlyPageOpened(t *testing.T) {
	raw, err := os.ReadFile("../../tests/fixtures/checkout-urls.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Good    string            `json:"good"`
		Hostile []json.RawMessage `json:"hostile"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil || cases.Good == "" || len(cases.Hostile) < 10 {
		t.Fatalf("the list: %v, %d hostile", err, len(cases.Hostile))
	}
	if page, ok := stripeCheckoutPage(cases.Good); !ok || page != cases.Good {
		t.Errorf("Stripe's own page is opened as %q (%v)", page, ok)
	}
	strings := 0
	for _, entry := range cases.Hostile {
		var address string
		if json.Unmarshal(entry, &address) != nil {
			continue // not a string: the answer's url is read as one or not at all
		}
		strings++
		if page, ok := stripeCheckoutPage(address); ok || page != "" {
			t.Errorf("%q would be opened as %q", address, page)
		}
	}
	if strings < 10 {
		t.Errorf("only %d addresses were tried", strings)
	}
}

// A card payment's page opens where the person is, whatever door the machine is asked
// through: the machine answers the page's address and opens nothing itself. The machine's
// own window opened none while its channel's handler opened the page for it; once it asked
// the route every device asks, nobody did, and the sheet waited on a page never shown.
// See postmortem/2026-12-25-the-same-machine-is-a-different-app-from-each-device.md.
func TestCardPageOpensOnThisDevice(t *testing.T) {
	for _, tc := range []struct {
		name, answer, opens string
	}{
		{"Stripe's hosted page", `{"ok":true,"session":"cs_1","url":"https://checkout.stripe.com/c/pay/cs_1","startedAt":1}`, "https://checkout.stripe.com/c/pay/cs_1"},
		{"an address that is not Stripe's", `{"ok":true,"session":"cs_1","url":"https://example.com/pay"}`, ""},
		{"a start the door refused", `{"ok":false,"reason":"unavailable"}`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// The source is a stand-in that is no source.Remote, as the machine's own window's is none.
			s, src, _, settle := runTeams(t)
			if _, remote := s.src.(*source.Remote); remote {
				t.Fatal("the stand-in is a Remote: this would not show what the window does")
			}
			src.checkout = tc.answer
			var opened []string
			was := externalOpener
			externalOpener = func(href string) { opened = append(opened, href) }
			t.Cleanup(func() { externalOpener = was })

			alive, stop := context.WithCancel(context.Background())
			t.Cleanup(stop)
			g := &importGate{link: "10.0.0.2:8639/paid-crew", alive: alive, stop: stop}
			s.openCardPage(g, source.Paid{Price: "5", Asset: "USD"})
			settle()

			if tc.opens == "" {
				if len(opened) != 0 || g.card != nil || g.fault == nil || g.busy {
					t.Fatalf("opened %q, card %+v, fault %+v, busy %v", opened, g.card, g.fault, g.busy)
				}
				return
			}
			if len(opened) != 1 || opened[0] != tc.opens {
				t.Fatalf("opened %q, want %q", opened, tc.opens)
			}
			if g.card == nil || g.card.wait.Session != "cs_1" || g.card.mode != "waiting" || g.fault != nil {
				t.Fatalf("the payment waited on: %+v, fault %+v", g.card, g.fault)
			}
		})
	}
}
