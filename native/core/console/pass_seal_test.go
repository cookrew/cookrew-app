package console

import (
	"encoding/json"
	"strings"
	"testing"
)

// A sealed-only refusal says what to do, from what this browser holds (owner 2026-12-08).
func TestSealedOnlyRefusalSaysWhatToDo(t *testing.T) {
	const id = "0f0e0d0c-0b0a-4908-8706-050403020100"
	refused := refusalOf(Answer{Status: 403, Body: json.RawMessage(`{"error":"sealed-only"}`)}, "fallback")
	if refused.Kind != "failed" || refused.Message != SealedOnlyCopy["unknown"] {
		t.Fatalf("refusal: %+v", refused)
	}
	kept := memKV{}
	if HoldsCode(kept, id) {
		t.Fatal("no code is held yet")
	}
	if got := WithSealReason(refused, HoldsCode(kept, id)); got.Message != SealedOnlyCopy["no-code"] {
		t.Fatalf("no code held: %q", got.Message)
	}
	kept[CodeKey(id)] = strings.Repeat("A", 43)
	if !HoldsCode(kept, id) {
		t.Fatal("a held code is not seen")
	}
	if got := WithSealReason(refused, true); got.Message != SealedOnlyCopy["unopened"] {
		t.Fatalf("code held: %q", got.Message)
	}
	other := Entered{Kind: "refused", Message: "Studio Mac is busy."}
	if got := WithSealReason(other, false); got != other {
		t.Fatalf("a machine's own words changed: %+v", got)
	}
	for why, sentence := range SealedOnlyCopy {
		if !strings.HasPrefix(sentence, "Pair ") && !strings.HasPrefix(sentence, "Try ") {
			t.Errorf("%s does not start with what to do: %q", why, sentence)
		}
		if strings.Contains(sentence, "takes only sealed") {
			t.Errorf("%s says what happened: %q", why, sentence)
		}
	}
}

// A pairing's code reaches the relay: taken off the address, filed when its machine is entered, never over a held one.
func TestHandedCodeIsFiledForItsMachine(t *testing.T) {
	const id = "0f0e0d0c-0b0a-4908-8706-050403020100"
	code, other := strings.Repeat("A", 43), strings.Repeat("B", 43)
	route := ParseRoute("/d/"+id, "")
	pending, kept := memKV{}, memKV{}
	if TakeHandedCode("#code=short", route, pending) || TakeHandedCode("#code="+code, ParseRoute("/", ""), pending) {
		t.Fatal("took a code that is not one, or for no machine")
	}
	if !TakeHandedCode("#code="+code, route, pending) {
		t.Fatal("the handed code was not taken")
	}
	if LandHandedCode("48e5b104-a62d-8f13-a322-2b66aee4dbeb", pending, kept) || HoldsCode(kept, id) {
		t.Fatal("filed under another machine")
	}
	if !LandHandedCode(strings.ToUpper(id), pending, kept) || !HoldsCode(kept, id) {
		t.Fatalf("not filed: %v", kept)
	}
	if _, waiting := pending.Get(HandedCodeKey); waiting {
		t.Fatal("still waiting after it landed")
	}
	// A link anybody could make never replaces a held code: it waits beside it.
	TakeHandedCode("code="+other, route, pending)
	LandHandedCode(id, pending, kept)
	if held, _ := kept.Get(CodeKey(id)); held != code {
		t.Fatalf("the held code was replaced: %q", held)
	}
	if next, _ := kept.Get(CodeKey(id) + ".next"); next != other {
		t.Fatalf("the new code is not waiting: %q", next)
	}
	if LandHandedCode(id, nil, kept) || TakeHandedCode("#code="+code, route, nil) {
		t.Fatal("no storage, nothing kept")
	}
}

// The tile says one line, the banner names the machines and the way, and only pairing sentences ask for it.
func TestPairingTileAndBanner(t *testing.T) {
	for _, why := range []string{"no-code", "code-replaced", "code-unverified", "unknown"} {
		if !NeedsPairing(SealedOnlyCopy[why]) {
			t.Errorf("%s does not ask to pair", why)
		}
	}
	if NeedsPairing(SealedOnlyCopy["unopened"]) || NeedsPairing("Studio Mac is busy.") {
		t.Fatal("asks to pair where pairing is not the remedy")
	}
	if PairingBanner(nil) != "" {
		t.Fatal("a banner with nobody asking")
	}
	one := PairingBanner([]string{"Studio Mac"})
	if one != "Pair this device with Studio Mac: on it, open New device → A phone, then type the code it shows on the pair page." {
		t.Fatalf("one: %q", one)
	}
	if many := PairingBanner([]string{"Studio Mac", "Road Laptop", "Attic"}); !strings.HasPrefix(many, "Pair this device with Studio Mac, Road Laptop and Attic: on each,") {
		t.Fatalf("many: %q", many)
	}
}
