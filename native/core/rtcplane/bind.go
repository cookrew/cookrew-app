package rtcplane

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"sort"
	"strings"
)

// THE BINDING (src/shared/rtc-bind.ts). DTLS on the data channel is checked
// against the fingerprints in the two SDPs, and both SDPs cross the relay,
// which reads them and could swap them. So the Mac signs the offer's
// fingerprints as it received them and its answer's with its account device
// key, and the answer is set only when that signature verifies over THIS end's
// own offer, by the key whose hash is the machine the link was opened to.
//
// The signed message (UTF-8, `\n` between lines, no trailing newline):
//
//	cookrew-rtc-bind/1
//	<machine device id, lower case>
//	<offer fingerprints>
//	<answer fingerprints>

// BindLabel is the first line of the signed message (RTC_BIND_LABEL).
const BindLabel = "cookrew-rtc-bind/1"

// Why a binding is refused. The texts are rtc-bind.ts's own, so a report reads
// the same from either client.
var (
	// ErrNoMachine: no machine was named, so nothing tells the Mac from the relay (RTC_NO_MACHINE).
	ErrNoMachine = errors.New("no machine in scope")
	// ErrNoBinding: the answer came with no binding: a Mac older than it, or the relay (RTC_NO_BINDING).
	ErrNoBinding      = errors.New("no binding")
	ErrUnreadableBind = errors.New("unreadable binding")
	ErrOtherMachine   = errors.New("binding for another machine")
	ErrNoFingerprint  = errors.New("no fingerprint")
	ErrKeyNotMachine  = errors.New("key is not the machine in scope")
	ErrBindNotProved  = errors.New("binding did not verify")
)

const (
	ed25519KeyBytes = 32
	ed25519SigBytes = 64
	// b64Max is the longest base64url text read (fromBase64Url's default).
	b64Max = 256
)

var (
	b64urlText = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	// One well-formed `a=fingerprint:` line (FINGERPRINT_LINE).
	fingerprintLine = regexp.MustCompile(`^a=fingerprint:([A-Za-z0-9-]{1,16}) ((?:[0-9A-Fa-f]{2}:)*[0-9A-Fa-f]{2})[ \t]*$`)
	// Any line that mentions a fingerprint at all, in any case.
	mentionsFingerprint = regexp.MustCompile(`(?i)fingerprint`)
	sdpLineBreak        = regexp.MustCompile(`\r?\n`)
	// Digest bytes per hash a fingerprint may use; any other hash is no fingerprint.
	digestBytes = map[string]int{"sha-256": 32, "sha-384": 48, "sha-512": 64}
)

// fromB64url is fromBase64Url: strict base64url with no padding, nil for anything else.
// The decoding is as lenient about a dangling last character as the browser's
// atob is (an impossible length is refused there and here).
func fromB64url(text string) []byte {
	if text == "" || len(text) > b64Max || !b64urlText.MatchString(text) || len(text)%4 == 1 {
		return nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(text)
	if err != nil {
		return nil
	}
	return raw
}

// Fingerprints is sdpFingerprints: every `a=fingerprint:` line of the SDP as
// `<hash lower case> <HEX UPPER CASE>`, distinct, sorted, joined by `,`. FAILS
// CLOSED: false for an SDP with none, or with any line that mentions a
// fingerprint and is not a well-formed one of a known hash at its own length.
func Fingerprints(sdp string) (string, bool) {
	found := map[string]bool{}
	for _, line := range sdpLineBreak.Split(sdp, -1) {
		if !mentionsFingerprint.MatchString(line) {
			continue
		}
		m := fingerprintLine.FindStringSubmatch(line)
		if m == nil {
			return "", false
		}
		hash, digest := strings.ToLower(m[1]), strings.ToUpper(m[2])
		if want, known := digestBytes[hash]; !known || strings.Count(digest, ":")+1 != want {
			return "", false
		}
		found[hash+" "+digest] = true
	}
	if len(found) == 0 {
		return "", false
	}
	list := make([]string, 0, len(found))
	for one := range found {
		list = append(list, one)
	}
	sort.Strings(list)
	return strings.Join(list, ","), true
}

// BindMessage is bindMessage: what the Mac signed, or false when either SDP has no readable fingerprint.
func BindMessage(device, offerSDP, answerSDP string) (string, bool) {
	offer, okOffer := Fingerprints(offerSDP)
	answer, okAnswer := Fingerprints(answerSDP)
	if !okOffer || !okAnswer {
		return "", false
	}
	return strings.Join([]string{BindLabel, strings.ToLower(device), offer, answer}, "\n"), true
}

// bindKey is the Ed25519 public members of a JWK (ed25519PublicKey): its `x` as
// sent and the 32 bytes it decodes to. False for any other key.
func bindKey(jwk json.RawMessage) (x string, key ed25519.PublicKey, ok bool) {
	var members map[string]json.RawMessage
	if len(jwk) == 0 || jwk[0] != '{' || json.Unmarshal(jwk, &members) != nil {
		return "", nil, false
	}
	kty, _ := jsonString(members["kty"])
	crv, _ := jsonString(members["crv"])
	x, isText := jsonString(members["x"])
	if kty != "OKP" || crv != "Ed25519" || !isText {
		return "", nil, false
	}
	raw := fromB64url(x)
	if len(raw) != ed25519KeyBytes {
		return "", nil, false
	}
	return x, ed25519.PublicKey(raw), true
}

// DeviceIDOfKey is deviceIdOfKey: the account device id an Ed25519 public JWK
// hashes to. SHA-256 of the SHA-256 of its RFC 7638 members, the first 16 bytes
// as a version 8 UUID, exactly as the Mac mints it (account-v2.ts · deviceIdFor).
func DeviceIDOfKey(jwk json.RawMessage) (string, bool) {
	x, _, ok := bindKey(jwk)
	if !ok {
		return "", false
	}
	// `x` is base64url text, so it needs no JSON escaping.
	thumbprint := sha256.Sum256([]byte(`{"crv":"Ed25519","kty":"OKP","x":"` + x + `"}`))
	sum := sha256.Sum256(thumbprint[:])
	id := sum[:16]
	id[6] = id[6]&0x0f | 0x80
	id[8] = id[8]&0x3f | 0x80
	h := hex.EncodeToString(id)
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32], true
}

// VerifyBind is checkRtcBind: may this answer be set? Nil only when the binding
// the Mac sent beside its answer is that machine's device key's signature over
// this end's own offer and the answer exactly as it will be set.
//
//   - offerSDP: the offer exactly as it was sent, never one the Mac says it saw.
//   - answerSDP: the answer exactly as it will be set.
//   - bind: the `bind` member of the Mac's reply, unread (nil or `null` when it sent none).
//   - machineID: the machine the link is opened to, by the registry's id (the
//     account listing's device id). It IS a hash of the device key, so nothing
//     the relay sends can name a key for it. Empty: nothing passes.
//
// No connect code is read or accepted: a crafted link can plant one.
func VerifyBind(offerSDP, answerSDP string, bind json.RawMessage, machineID string) error {
	if machineID == "" {
		return ErrNoMachine
	}
	expected := strings.ToLower(machineID)
	var members map[string]json.RawMessage
	if bind = bytes.TrimSpace(bind); len(bind) == 0 || bind[0] != '{' || json.Unmarshal(bind, &members) != nil {
		return ErrNoBinding
	}
	device, isText := jsonString(members["device"])
	if v, isNumber := jsonNumber(members["v"]); !isNumber || v != 1 || !isText {
		return ErrUnreadableBind
	}
	if strings.ToLower(device) != expected {
		return ErrOtherMachine
	}
	message, ok := BindMessage(expected, offerSDP, answerSDP)
	if !ok {
		return ErrNoFingerprint
	}
	if id, ok := DeviceIDOfKey(members["jwk"]); !ok || id != expected {
		return ErrKeyNotMachine
	}
	_, key, _ := bindKey(members["jwk"])
	sigText, _ := jsonString(members["sig"])
	sig := fromB64url(sigText)
	if len(sig) != ed25519SigBytes || !ed25519.Verify(key, []byte(message), sig) {
		return ErrBindNotProved
	}
	return nil
}
