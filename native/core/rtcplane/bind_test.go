package rtcplane

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestFingerprintsAgreeWithTheMac(t *testing.T) {
	v := loadVectors(t)
	if len(v.Fingerprints) < 9 {
		t.Fatalf("%d fingerprint vectors", len(v.Fingerprints))
	}
	for name, c := range v.Fingerprints {
		got, ok := Fingerprints(c.SDP)
		switch {
		case c.Canon == nil && ok:
			t.Errorf("%s: read %q, the Mac reads none", name, got)
		case c.Canon != nil && (!ok || got != *c.Canon):
			t.Errorf("%s: read %q (%v), the Mac %q", name, got, ok, *c.Canon)
		}
	}
}

func TestBindFromTheMacVerifies(t *testing.T) {
	v := loadVectors(t)
	if id, ok := DeviceIDOfKey(v.JWK); !ok || id != v.Device {
		t.Fatalf("the key's id is %q (%v), the Mac says %q", id, ok, v.Device)
	}
	if message, ok := BindMessage(v.Device, v.OfferSDP, v.AnswerSDP); !ok || message != v.Message {
		t.Fatalf("the message is %q, the Mac signed %q", message, v.Message)
	}
	if err := VerifyBind(v.OfferSDP, v.AnswerSDP, v.Bind, v.Device); err != nil {
		t.Fatalf("the Mac's own binding was refused: %v", err)
	}
	// The registry's id in another case is the same machine.
	if err := VerifyBind(v.OfferSDP, v.AnswerSDP, v.Bind, strings.ToUpper(v.Device)); err != nil {
		t.Fatalf("refused for the id in upper case: %v", err)
	}
	// The line ends are not part of what is signed: only the fingerprints are.
	if err := VerifyBind(strings.ReplaceAll(v.OfferSDP, "\r\n", "\n"), v.AnswerSDP, v.Bind, v.Device); err != nil {
		t.Fatalf("refused with other line ends: %v", err)
	}
}

// edit returns the binding with one member replaced (or removed, for a nil value).
func edit(t *testing.T, bind json.RawMessage, member string, value any) json.RawMessage {
	t.Helper()
	var members map[string]any
	if err := json.Unmarshal(bind, &members); err != nil {
		t.Fatal(err)
	}
	if value == nil {
		delete(members, member)
	} else {
		members[member] = value
	}
	raw, _ := json.Marshal(members)
	return raw
}

func TestBindTamperedIsRefused(t *testing.T) {
	v := loadVectors(t)
	var bind struct {
		Sig string `json:"sig"`
		JWK struct {
			X string `json:"x"`
		} `json:"jwk"`
	}
	if err := json.Unmarshal(v.Bind, &bind); err != nil {
		t.Fatal(err)
	}
	// A relay in the middle puts its own certificate's fingerprint in one of the SDPs.
	swap := func(sdp string) string { return strings.Replace(sdp, ":1F:", ":2F:", 1) }
	swapAnswer := func(sdp string) string { return strings.Replace(sdp, ":cf:", ":c0:", 1) }
	if swap(v.OfferSDP) == v.OfferSDP || swapAnswer(v.AnswerSDP) == v.AnswerSDP {
		t.Fatal("the swap changed nothing")
	}
	// Another key, RFC 8032 section 7.1 test 2's public half: a real key that is not this machine's.
	const otherKey = "PUAXw-hDiVqStwqnTRt-vJyYLM8uxJaMwM1V8Sr0Zgw"
	flipped := []byte(bind.Sig)
	if flipped[10] == 'A' {
		flipped[10] = 'B'
	} else {
		flipped[10] = 'A'
	}
	cases := []struct {
		name          string
		offer, answer string
		bind          json.RawMessage
		machine       string
		want          error
	}{
		{"no machine named", v.OfferSDP, v.AnswerSDP, v.Bind, "", ErrNoMachine},
		{"no binding sent", v.OfferSDP, v.AnswerSDP, nil, v.Device, ErrNoBinding},
		{"a null binding", v.OfferSDP, v.AnswerSDP, json.RawMessage(`null`), v.Device, ErrNoBinding},
		{"an array for a binding", v.OfferSDP, v.AnswerSDP, json.RawMessage(`[1]`), v.Device, ErrNoBinding},
		{"a text for a binding", v.OfferSDP, v.AnswerSDP, json.RawMessage(`"bind"`), v.Device, ErrNoBinding},
		{"another version", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "v", 2), v.Device, ErrUnreadableBind},
		{"the version as text", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "v", "1"), v.Device, ErrUnreadableBind},
		{"no device", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "device", nil), v.Device, ErrUnreadableBind},
		{"for another machine", v.OfferSDP, v.AnswerSDP, v.Bind, "00000000-0000-8000-8000-000000000000", ErrOtherMachine},
		{"names the machine, signed for another", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "device", "00000000-0000-8000-8000-000000000000"), "00000000-0000-8000-8000-000000000000", ErrKeyNotMachine},
		{"the offer's fingerprint swapped", swap(v.OfferSDP), v.AnswerSDP, v.Bind, v.Device, ErrBindNotProved},
		{"the answer's fingerprint swapped", v.OfferSDP, swapAnswer(v.AnswerSDP), v.Bind, v.Device, ErrBindNotProved},
		{"a second fingerprint added to the answer", v.OfferSDP, v.AnswerSDP + "a=fingerprint:sha-256 " + strings.Repeat("AB:", 31) + "AB\r\n", v.Bind, v.Device, ErrBindNotProved},
		{"an offer with no fingerprint", "v=0\r\n", v.AnswerSDP, v.Bind, v.Device, ErrNoFingerprint},
		{"an answer with a fingerprint it cannot read", v.OfferSDP, v.AnswerSDP + "a=fingerprint:md5 00:11\r\n", v.Bind, v.Device, ErrNoFingerprint},
		{"another key", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "jwk", map[string]string{"kty": "OKP", "crv": "Ed25519", "x": otherKey}), v.Device, ErrKeyNotMachine},
		{"a key of another kind", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "jwk", map[string]string{"kty": "EC", "crv": "P-256", "x": bind.JWK.X}), v.Device, ErrKeyNotMachine},
		{"no key", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "jwk", nil), v.Device, ErrKeyNotMachine},
		{"a signature with one letter changed", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "sig", string(flipped)), v.Device, ErrBindNotProved},
		{"a short signature", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "sig", bind.Sig[:40]), v.Device, ErrBindNotProved},
		{"a padded signature", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "sig", bind.Sig+"=="), v.Device, ErrBindNotProved},
		{"no signature", v.OfferSDP, v.AnswerSDP, edit(t, v.Bind, "sig", nil), v.Device, ErrBindNotProved},
		{"offer and answer the other way round", v.AnswerSDP, v.OfferSDP, v.Bind, v.Device, ErrBindNotProved},
	}
	for _, c := range cases {
		if err := VerifyBind(c.offer, c.answer, c.bind, c.machine); !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", c.name, err, c.want)
		}
	}
}
