package console

import (
	"context"
	"encoding/json"
	"strings"
	"time"
)

// THE DEVICE PASS AND EACH MACHINE'S DOOR (account-pair-client.ts): prove it is
// you once to the registry and keep the twelve-hour pass; then enter any
// machine of the account by handing it the pass and signing its challenge
// with this browser's key.

const (
	GrantKey    = "cr_grant"
	GrantMargin = 60 * time.Second
	pairContext = "cookrew-pair/2"
	pairOffer   = "/api/pair"
	pairBegin   = "/api/pair/begin"
	pairFinish  = "/api/pair"
	grantOpts   = "/v2/me/device-grant/options"
	grantIssue  = "/v2/me/device-grant"
)

// PairTranscript is shared/account-pair.ts · pairTranscript.
func PairTranscript(desktopID, challengeID, nonce, deviceID string) string {
	return pairContext + " " + desktopID + " " + challengeID + " " + nonce + " " + deviceID
}

// HTTP is JSON at one base (account-pair-client.ts · Http): a status and a body, never an error for a status.
type HTTP interface {
	Get(ctx context.Context, path string) Answer
	Post(ctx context.Context, path string, body any) Answer
}

// GrantStore holds the pass: one browser, one key, one pass.
type GrantStore interface {
	Read() *Grant
	Write(Grant)
	Clear()
}

// KVGrants keeps the pass in the browser's storage under cr_grant.
type KVGrants struct{ KV KV }

func (g KVGrants) Read() *Grant {
	raw, ok := g.KV.Get(GrantKey)
	if !ok {
		return nil
	}
	return readGrant(json.RawMessage(raw))
}

func (g KVGrants) Write(grant Grant) {
	raw, _ := json.Marshal(grant)
	_ = g.KV.Set(GrantKey, string(raw))
}

func (g KVGrants) Clear() { g.KV.Remove(GrantKey) }

func readGrant(raw json.RawMessage) *Grant {
	m := record(raw)
	g, ok1 := str(m, "grant")
	e, ok2 := num(m, "exp")
	d, ok3 := str(m, "deviceId")
	if !ok1 || !ok2 || !ok3 {
		return nil
	}
	return &Grant{g, e, d}
}

// HeldGrant is a pass still good for more than the margin, for this device.
func HeldGrant(grants GrantStore, deviceID string, now time.Time) *Grant {
	g := grants.Read()
	if g != nil && g.DeviceID == deviceID && g.Exp-float64(now.UnixMilli()) > float64(GrantMargin.Milliseconds()) {
		return g
	}
	return nil
}

// GrantOptions is how this account can prove itself for a pass.
type GrantOptions struct {
	Methods struct {
		Password bool `json:"password"`
		Passkey  bool `json:"passkey"`
	} `json:"methods"`
	NeedsPassword bool            `json:"needsPassword"`
	Passkey       json.RawMessage `json:"passkey"`
}

// AskGrantOptions is grantOptions: nil when the registry cannot be asked.
func AskGrantOptions(ctx context.Context, registry HTTP) *GrantOptions {
	a := registry.Post(ctx, grantOpts, map[string]any{})
	if a.Status != 200 || record(a.Body) == nil {
		return nil
	}
	var o GrantOptions
	if json.Unmarshal(a.Body, &o) != nil {
		return nil
	}
	return &o
}

// Passkey asks the browser's WebAuthn for an assertion to the registry's
// options.passkey; nil with cancelled when the person said no.
type Passkey func(ctx context.Context, options json.RawMessage) (credential map[string]any, cancelled bool, err error)

// Prove is the outcome of proving it is you (ProveResult).
type Prove struct {
	// Kind: granted, refused, needs-password, cancelled, failed.
	Kind    string
	Message string
}

// ProveForGrant is proveForGrant with the passkey (password "" is the passkey; the password itself is never typed here).
func ProveForGrant(ctx context.Context, registry HTTP, grants GrantStore, passkey Passkey, options *GrantOptions) Prove {
	if options.NeedsPassword {
		return Prove{Kind: "needs-password"}
	}
	if len(options.Passkey) == 0 || string(options.Passkey) == "null" || passkey == nil {
		return Prove{Kind: "failed", Message: "This browser cannot use a passkey here. Type the account password."}
	}
	credential, cancelled, err := passkey(ctx, options.Passkey)
	if err != nil {
		return Prove{Kind: "failed", Message: "cookrew.dev sent a passkey request this browser cannot read."}
	}
	if cancelled || credential == nil {
		return Prove{Kind: "cancelled"}
	}
	a := registry.Post(ctx, grantIssue, map[string]any{"credential": credential})
	if a.Status == 201 {
		if g := readGrant(a.Body); g != nil {
			grants.Write(*g)
			return Prove{Kind: "granted"}
		}
	}
	if a.Status == 409 {
		return Prove{Kind: "needs-password"}
	}
	return Prove{Kind: "refused", Message: messageOf(a.Body, "cookrew.dev did not take that. Try again.")}
}

// Entered is the outcome of a door (EnterResult).
type Entered struct {
	// Kind: entered, no-device, needs-proof, refused, failed.
	Kind    string
	Token   string
	Message string
}

// machineSentence is a machine's `error` sentence or the registry's `message`.
func machineSentence(body json.RawMessage, fallback string) string {
	m := record(body)
	if s, ok := str(m, "message"); ok {
		return s
	}
	if s, ok := str(m, "error"); ok && strings.Contains(s, " ") {
		return s
	}
	return fallback
}

// SealedOnlyCopy is account-pair-client.ts · SEALED_ONLY_COPY.
var SealedOnlyCopy = map[string]string{
	"no-code":         "Pair this device with the machine: on the machine, open New device → A phone, then type the code it shows on the pair page.",
	"unopened":        "Try again in a moment, with the machine awake and online.",
	"code-replaced":   "Pair this device again with the machine's new code: on the machine, open New device → A phone, then type the code it shows on the pair page.",
	"code-unverified": "Pair this device again, from the machine itself: on the machine, open New device → A phone, then type the code it shows on the pair page.",
	"unknown":         "Pair this device with the machine: on the machine, open New device → A phone, then type the code it shows on the pair page. Already paired? Try again in a moment.",
}

// SealedOnlyTile is account-pair-client.ts · SEALED_ONLY_TILE: a tile's one line for any pairing sentence.
const SealedOnlyTile = "Pair this device to see inside."

// NeedsPairing is account-pair-client.ts · needsPairing: does the page's own sentence ask this device to pair?
func NeedsPairing(message string) bool {
	switch message {
	case SealedOnlyCopy["no-code"], SealedOnlyCopy["code-replaced"], SealedOnlyCopy["code-unverified"], SealedOnlyCopy["unknown"]:
		return true
	}
	return false
}

// PairingBanner is console-devices.ts · pairingBanner: the line over the machines that ask this device to pair, or "".
func PairingBanner(names []string) string {
	if len(names) == 0 {
		return ""
	}
	named, on := names[0], "it"
	if len(names) > 1 {
		named, on = strings.Join(names[:len(names)-1], ", ")+" and "+names[len(names)-1], "each"
	}
	return "Pair this device with " + named + ": on " + on + ", open New device → A phone, then type the code it shows on the pair page."
}

// refusalOf is a machine's refusal as this page reports it: a sealed-only one in the page's own words.
func refusalOf(a Answer, fallback string) Entered {
	m := record(a.Body)
	if e, _ := str(m, "error"); a.Status == 403 && e == "sealed-only" {
		why, _ := str(m, "seal")
		if said, ok := SealedOnlyCopy[why]; ok && why != "unknown" {
			return Entered{Kind: "failed", Message: said}
		}
		return Entered{Kind: "failed", Message: SealedOnlyCopy["unknown"]}
	}
	return Entered{Kind: "refused", Message: machineSentence(a.Body, fallback)}
}

// HoldsCode says whether this browser keeps a well-formed connect code for the machine (Relay.sealed's own test).
func HoldsCode(kept KV, machineID string) bool {
	code, ok := kept.Get(CodeKey(machineID))
	return ok && codeShape.MatchString(code)
}

// WithSealReason says a sealed-only refusal the machine gave no reason for in
// the words of what this browser holds (account-pair-client.ts · sealedAgain):
// no connect code is a pairing to make; a held one is a session that did not
// open just now. Anything else is as it was.
func WithSealReason(e Entered, holdsCode bool) Entered {
	if e.Kind != "failed" || e.Message != SealedOnlyCopy["unknown"] {
		return e
	}
	if holdsCode {
		return Entered{Kind: "failed", Message: SealedOnlyCopy["unopened"]}
	}
	return Entered{Kind: "failed", Message: SealedOnlyCopy["no-code"]}
}

// EnterWithGrant enters one machine with the held pass: its challenge, signed with this browser's key.
func EnterWithGrant(ctx context.Context, machine HTTP, device Device, grants GrantStore, desktopID string, now time.Time) Entered {
	if device == nil {
		return Entered{Kind: "no-device"}
	}
	p := device.Payload()
	grant := HeldGrant(grants, p.ID, now)
	if grant == nil {
		return Entered{Kind: "needs-proof"}
	}
	asking := map[string]any{"deviceId": p.ID, "jwk": p.JWK, "name": p.Name}
	begun := machine.Post(ctx, pairBegin, map[string]any{"device": asking, "grant": grant.Grant})
	ch := record(begun.Body)
	if o, _ := str(ch, "outcome"); o == "regrant" {
		grants.Clear()
		return Entered{Kind: "needs-proof"}
	}
	challengeID, ok1 := str(ch, "challengeId")
	nonce, ok2 := str(ch, "nonce")
	if begun.Status != 200 || !ok1 || !ok2 {
		return refusalOf(begun, "This machine did not start an entry. Try again.")
	}
	if d, _ := str(ch, "desktopId"); d != desktopID {
		return Entered{Kind: "failed", Message: "This is not the machine this page was opened for."}
	}
	sig, err := device.Sign([]byte(PairTranscript(desktopID, challengeID, nonce, p.ID)))
	if err != nil {
		return Entered{Kind: "failed", Message: "This browser could not sign with its Cookrew key. Sign out and in again."}
	}
	finished := machine.Post(ctx, pairFinish, map[string]any{"challengeId": challengeID, "device": asking, "grant": grant.Grant, "sig": b64u(sig)})
	ans := record(finished.Body)
	var okTrue bool
	_ = json.Unmarshal(ans["ok"], &okTrue)
	token, hasToken := str(ans, "token")
	if d, _ := str(ans, "desktopId"); finished.Status == 200 && okTrue && hasToken && d == desktopID {
		return Entered{Kind: "entered", Token: token}
	}
	if o, _ := str(ans, "outcome"); o == "regrant" {
		grants.Clear()
		return Entered{Kind: "needs-proof"}
	}
	said := refusalOf(finished, "This machine did not take that. Try again.")
	if said.Kind == "failed" {
		return said
	}
	return Entered{Kind: "refused", Message: said.Message}
}
