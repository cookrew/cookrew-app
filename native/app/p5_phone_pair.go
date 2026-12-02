package app

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"strconv"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/seal2"
)

// A PHONE PAIRED WITH THE CODE (shared/phone-pair.ts): a computer, a phone and a
// watch all pair with the one eight-character code a Mac shows, in the same
// dialog. The code joins the phone to the account; it cannot also carry the
// Mac's connect code, so that code crosses in a box only the phone can open,
// made only after the owner has seen the same six words on both screens.
//
//	claim   phone → Mac   the code, its fresh X25519 key P, and c = H(P ‖ r)
//	answer  Mac → phone   the Mac's fresh X25519 key M and a nonce n
//	reveal  phone → Mac   r; the Mac checks it against c
//	words   both screens  six words over P, M, n and r
//	result  phone → Mac   the box, which only the holder of P's private half opens
//
// Plain X25519, HKDF and AES-GCM, the same on both sides (seal2 does its own the
// same way). The page that runs it is ConsolePairPage.go · consolePairPage.

const (
	p5PhonePairLabel   = "cookrew-phone-pair/1"
	p5PairKeyBytes     = 32
	p5PairNonceBytes   = 16
	p5PairSecretBytes  = 16
	p5PairIVBytes      = 12
	p5PairBoxMax       = 4096
	p5PairArmed        = "/api/pair/phone/armed"
	p5PairClaim        = "/api/pair/phone/claim"
	p5PairReveal       = "/api/pair/phone/reveal"
	p5PairResult       = "/api/pair/phone/result"
	p5PairRateWaitMs   = 60000
	p5PairResultPollMs = 1500
	p5PairResultWaitMs = 5 * 60 * 1000
)

// p5PairCopy is PAIR_PAGE_COPY.
const (
	p5PageHead       = "Pair this phone"
	p5PageLead       = "Type the pair code a computer shows in New device → A phone."
	p5PageCodeLabel  = "Pair code"
	p5PageGo         = "Pair"
	p5PageNotYou     = "Sign out"
	p5PageChecking   = "Checking this browser…"
	p5PageJoining    = "Joining your account…"
	p5PageFinding    = "Finding the computer that showed the code…"
	p5PageWords      = "Check that the computer shows these six words, then press Same words there."
	p5PageWaiting    = "Waiting for the computer…"
	p5PageDone       = "Paired. Opening the computer…"
	p5PageShape      = "A pair code is eight letters and digits, like K7QM-3XRA."
	p5PageBadCode    = "Cookrew did not take that code. Check it against the computer: a code works once, for ten minutes. If it was already tried, get a new one there."
	p5PageUsedUp     = "That code is used up now. Get a new one on the computer (New device → A phone) and type it here."
	p5PageWrongHere  = "That is not the code the computer shows. Check it and try again."
	p5PageBurned     = "Too many wrong codes: the computer dropped this one. Get a new one there."
	p5PagePaused     = "The computer is resting after several wrong codes. Wait a minute, then try again."
	p5PageLocked     = "Your account needs a new password before a phone can join. Change it on the computer, then get a new code."
	p5PageNoComputer = "No computer of your account has a code on offer right now. Get a new code on the computer and keep its New device dialog open."
	p5PageEnded      = "This browser’s sign-in has ended. Sign out here, then type the code again."
	p5PageRemoved    = "This phone was signed out or taken off the account while it waited. Nothing was paired. Get a new code to try again."
	p5PageClaimFail  = "The computer did not take this code. Get a new one and try again."
	p5PageRefused    = "The computer said the words were not the same, or took this phone off the account. Nothing was paired. Get a new code to try again."
	p5PageTimedOut   = "Nobody answered on the computer. Get a new code to try again."
	p5PageUnreadable = "The computer’s answer could not be opened here. Get a new code to try again."
	p5PageOffline    = "Cookrew could not be reached. Check the connection and try again."
)

func p5PageAs(username string) string { return "Signed in as @" + username + " in this browser." }
func p5PageRate(seconds int) string {
	return "Too many tries from this network. Try again in " + strconv.Itoa(seconds) + " s."
}
func p5PageNoComputerAs(username string) string {
	return "No computer of @" + username + " has this code on offer. If the code is from another account’s computer, sign out above and press Pair again. Otherwise the code ran out or was used: get a new one and keep the computer’s dialog open."
}

// p5PlainPairCode is plainPairCode: one case, no dash or spaces.
func p5PlainPairCode(code string) string {
	var b strings.Builder
	for _, r := range code {
		if isJSSpace(r) || r == '-' {
			continue
		}
		b.WriteRune(r)
	}
	return jsUpper(b.String())
}

// p5CanonicalCode is canonicalCode: "ABCD-EFGH" for a code the registry could
// have minted, or none. A pasted link's fragment is read as the code.
func p5CanonicalCode(typed string) (string, bool) {
	tail := typed
	if i := strings.LastIndex(typed, "#"); i >= 0 {
		tail = typed[i+1:]
	}
	decoded := tail
	if d, err := url.QueryUnescape(tail); err == nil {
		decoded = d
	}
	plain := p5PlainPairCode(decoded)
	if len(plain) != 8 {
		return "", false
	}
	for _, r := range plain {
		if !(r >= 'A' && r <= 'Z' || r >= '0' && r <= '9') {
			return "", false
		}
	}
	return plain[:4] + "-" + plain[4:], true
}

// p5PairCommitOf is commitOf: H(label ‖ " commit" ‖ 0 ‖ pub ‖ secret).
func p5PairCommitOf(pub, secret []byte) []byte {
	h := sha256.New()
	h.Write([]byte(p5PhonePairLabel + " commit"))
	h.Write([]byte{0})
	h.Write(pub)
	h.Write(secret)
	return h.Sum(nil)
}

// p5PairWordsInput is WordsInput.
type p5PairWordsInput struct {
	phone, mac, nonce, secret []byte
}

func p5PairTranscript(in p5PairWordsInput, machine string) []byte {
	h := sha256.New()
	h.Write([]byte(p5PhonePairLabel + " transcript"))
	h.Write([]byte{0})
	h.Write(in.phone)
	h.Write(in.mac)
	h.Write(in.nonce)
	h.Write(in.secret)
	h.Write([]byte(machine))
	return h.Sum(nil)
}

// p5PairWordsOf is phonePairWords: the six words both screens show.
func p5PairWordsOf(in p5PairWordsInput) ([]string, error) {
	if len(in.phone) != p5PairKeyBytes || len(in.mac) != p5PairKeyBytes {
		return nil, errors.New("an X25519 key is 32 bytes")
	}
	if len(in.nonce) != p5PairNonceBytes || len(in.secret) != p5PairSecretBytes {
		return nil, errors.New("bad words input")
	}
	h := sha256.New()
	h.Write([]byte(p5PhonePairLabel + " words"))
	h.Write([]byte{0})
	h.Write(in.phone)
	h.Write(in.mac)
	h.Write(in.nonce)
	h.Write(in.secret)
	return fingerprintWordsOf(h.Sum(nil))[:6], nil
}

// p5PairBoxKey is boxKey: ECDH of my private half and theirs, bound to the
// transcript. Nil for a key that is no key, or a low-order one (a zero secret).
func p5PairBoxKey(mine *ecdh.PrivateKey, theirs []byte, in p5PairWordsInput, machine string) []byte {
	if len(theirs) != p5PairKeyBytes {
		return nil
	}
	key, err := ecdh.X25519().NewPublicKey(theirs)
	if err != nil {
		return nil
	}
	shared, err := mine.ECDH(key)
	if err != nil {
		return nil
	}
	zero := true
	for _, b := range shared {
		if b != 0 {
			zero = false
			break
		}
	}
	if zero {
		return nil
	}
	return seal2.HKDF(shared, p5PairTranscript(in, machine), p5PhonePairLabel+" box", p5PairKeyBytes)
}

// p5PairHandoff is PhoneHandoff: the console address the QR used to carry, and
// the machine it is for.
type p5PairHandoff struct{ URL, Machine string }

// p5PairOpenHandoff is openHandoff: the box, or none for any box that does not
// open to a whole handoff for this machine.
func p5PairOpenHandoff(phone *ecdh.PrivateKey, in p5PairWordsInput, machine string, box json.RawMessage) *p5PairHandoff {
	var b struct {
		IV string `json:"iv"`
		CT string `json:"ct"`
	}
	if json.Unmarshal(box, &b) != nil || b.IV == "" || b.CT == "" {
		return nil
	}
	iv := decodeBase64Url(b.IV)
	ct := decodeBase64Url(b.CT)
	if iv == nil || ct == nil || len(iv) != p5PairIVBytes || len(ct) > p5PairBoxMax {
		return nil
	}
	key := p5PairBoxKey(phone, in.mac, in, machine)
	if key == nil {
		return nil
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil
	}
	plain, err := aead.Open(nil, iv, ct, []byte(p5PhonePairLabel))
	if err != nil {
		return nil
	}
	var parsed any
	if json.Unmarshal(plain, &parsed) != nil {
		return nil
	}
	rec, ok := parsed.(map[string]any)
	if !ok {
		return nil
	}
	u, ok1 := rec["url"].(string)
	m, ok2 := rec["machine"].(string)
	if !ok1 || !ok2 || m != machine {
		return nil
	}
	return &p5PairHandoff{URL: u, Machine: machine}
}

// p5PairReadClaimAnswer is readClaimAnswer: the claim's answer as the phone
// reads it, none for anything else.
func p5PairReadClaimAnswer(body json.RawMessage) (mac, nonce []byte, machine string, ok bool) {
	var b struct {
		OK      bool   `json:"ok"`
		Machine string `json:"machine"`
		Mac     string `json:"mac"`
		Nonce   string `json:"nonce"`
	}
	if json.Unmarshal(body, &b) != nil || !b.OK || !isUUIDish(b.Machine) {
		return nil, nil, "", false
	}
	mac = decodeBase64Url(b.Mac)
	nonce = decodeBase64Url(b.Nonce)
	if mac == nil || len(mac) != p5PairKeyBytes || nonce == nil || len(nonce) != p5PairNonceBytes {
		return nil, nil, "", false
	}
	return mac, nonce, b.Machine, true
}

// isUUIDish is /^[0-9a-f-]{36}$/.
func isUUIDish(s string) bool {
	if len(s) != 36 {
		return false
	}
	for _, r := range s {
		if !(r >= '0' && r <= '9' || r >= 'a' && r <= 'f' || r == '-') {
			return false
		}
	}
	return true
}

// p5PairHandoffAddress is handoffAddress: on the console's own origin, at that
// machine's page, with a code in its fragment or none; "" for anything else.
func p5PairHandoffAddress(h *p5PairHandoff, consoleOrigin string) string {
	u, err := url.Parse(h.URL)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	if u.Scheme+"://"+u.Host != consoleOrigin || u.Path != "/d/"+h.Machine || u.RawQuery != "" {
		return ""
	}
	if u.Fragment != "" && !strings.HasPrefix(u.Fragment, "code=") {
		return ""
	}
	return u.String()
}

// p5PairNewKey is newX25519: a fresh key pair; the private half never leaves.
func p5PairNewKey() (*ecdh.PrivateKey, []byte, error) {
	priv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	return priv, priv.PublicKey().Bytes(), nil
}

func p5PairRandom(n int) []byte {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return b
}

func p5PairB64(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// p5PairSeal is the Mac's side of the box (sealHandoff): the handoff sealed to
// the phone's key. Nil when the phone's key is no key.
func p5PairSeal(mac *ecdh.PrivateKey, in p5PairWordsInput, h *p5PairHandoff) json.RawMessage {
	key := p5PairBoxKey(mac, in.phone, in, h.Machine)
	if key == nil {
		return nil
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil
	}
	iv := p5PairRandom(p5PairIVBytes)
	plain, _ := json.Marshal(struct {
		URL     string `json:"url"`
		Machine string `json:"machine"`
	}{h.URL, h.Machine})
	ct := aead.Seal(nil, iv, plain, []byte(p5PhonePairLabel))
	raw, _ := json.Marshal(map[string]string{"iv": p5PairB64(iv), "ct": p5PairB64(ct)})
	return raw
}
