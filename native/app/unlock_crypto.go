package app

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"strings"
)

// The unlock's arithmetic, as the renderer does it with WebCrypto:
// shared/key-fingerprint.ts (the words), use/unlock-seal.ts (a password
// sealed to the Mac's key) and shared/unlock-grant.ts (this device's side of
// setting up unlock with no QR). X25519 keys travel as SPKI, base64url.

//go:embed fingerprint-words.json
var fingerprintWordsJSON []byte

var fingerprintWords = func() []string {
	var w []string
	if json.Unmarshal(fingerprintWordsJSON, &w) != nil || len(w) != 2048 {
		panic("fingerprint-words.json: want 2048 words (node parity/oracle/fingerprint-words.mjs)")
	}
	return w
}()

var b64Shape = regexp.MustCompile(`^[A-Za-z0-9+/]+=*$`)

// decodeBase64Url is key-fingerprint.ts · decodeBase64Url (atob's leniency on the padding included).
func decodeBase64Url(value string) []byte {
	n := strings.NewReplacer("-", "+", "_", "/").Replace(value)
	n = strings.Join(strings.Fields(n), "")
	if n == "" || !b64Shape.MatchString(n) {
		return nil
	}
	// normalised.padEnd(ceil(len/4)*4, '='), then atob's forgiving-base64:
	// a length of 4k loses up to two trailing '=', 4k+1 is refused, an '='
	// left anywhere is refused, and the spare bits are ignored.
	n += strings.Repeat("=", (4-len(n)%4)%4)
	for i := 0; i < 2 && strings.HasSuffix(n, "="); i++ {
		n = n[:len(n)-1]
	}
	if len(n)%4 == 1 || strings.Contains(n, "=") {
		return nil
	}
	b, err := base64.RawStdEncoding.DecodeString(n)
	if err != nil {
		return nil
	}
	return b
}

func b64u(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// fingerprintWordsOf is key-fingerprint.ts · wordsOf: six words of eleven bits.
func fingerprintWordsOf(digest []byte) []string {
	words := make([]string, 0, 6)
	for word := 0; word < 6; word++ {
		index := 0
		for bit := 0; bit < 11; bit++ {
			pos := word*11 + bit
			var b byte
			if pos>>3 < len(digest) {
				b = digest[pos>>3]
			}
			index = index<<1 | int(b>>(7-pos&7)&1)
		}
		words = append(words, fingerprintWords[index])
	}
	return words
}

// wordsOfKey is unlock-seal.ts · wordsOfKey: the Mac's key in six words.
func wordsOfKey(key string) ([]string, error) {
	raw := decodeBase64Url(key)
	if raw == nil {
		return nil, errors.New("This Mac sent a key that cannot be read")
	}
	d := sha256.Sum256(raw)
	return fingerprintWordsOf(d[:]), nil
}

func x25519Of(spki []byte) (*ecdh.PublicKey, error) {
	k, err := x509.ParsePKIXPublicKey(spki)
	if err != nil {
		return nil, err
	}
	pub, ok := k.(*ecdh.PublicKey)
	if !ok || pub.Curve() != ecdh.X25519() {
		return nil, errors.New("not an X25519 key")
	}
	return pub, nil
}

func spkiOf(pub *ecdh.PublicKey) string {
	b, _ := x509.MarshalPKIXPublicKey(pub)
	return b64u(b)
}

func gcmOf(key []byte) cipher.AEAD {
	block, _ := aes.NewCipher(key)
	g, _ := cipher.NewGCM(block)
	return g
}

var zeroIV = make([]byte, 12)

const (
	unlockInfo        = "mac-unlock/1"
	rememberInfo      = "mac-unlock-remember/1"
	unlockPasswordMax = 128
	unlockNeedsSeal   = "A password only reaches this Mac inside its sealed session."
)

// sealForMac is unlock-seal.ts · sealForMac: "<my spki>.<AES-GCM box>", the key
// HKDF'd from a fresh X25519 exchange with the Mac's key.
func sealForMac(key, plaintext, info string) (string, error) {
	raw := decodeBase64Url(key)
	if raw == nil {
		return "", errors.New("This Mac sent a key that cannot be read")
	}
	mac, err := x25519Of(raw)
	if err != nil {
		return "", err
	}
	mine, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	shared, err := mine.ECDH(mac)
	if err != nil {
		return "", err
	}
	bits, err := hkdf.Key(sha256.New, shared, []byte{}, "cookrew-relay/1 body "+info, 32)
	if err != nil {
		return "", err
	}
	return spkiOf(mine.PublicKey()) + "." + b64u(gcmOf(bits).Seal(nil, zeroIV, []byte(plaintext), nil)), nil
}

// ---- shared/unlock-grant.ts, this device's side

const (
	grantLabel = "cookrew-unlock-grant/1"
	grantWords = 4
)

var grantNonceShape = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

func sha256Of(text string) []byte { d := sha256.Sum256([]byte(text)); return d[:] }

func grantNonce() string {
	b := make([]byte, 32)
	rand.Read(b)
	return b64u(b)
}

func commitmentOf(phoneKey, phoneNonce string) string {
	return b64u(sha256Of(grantLabel + " commit " + phoneKey + " " + phoneNonce))
}

type grantRecord struct {
	ID, MacKey, MacNonce, UnlockKey, PhoneKey, PhoneNonce string
}

func grantDigest(r grantRecord) []byte {
	return sha256Of(grantLabel + " record " + r.ID + " " + r.MacKey + " " + r.MacNonce + " " + r.UnlockKey + " " + r.PhoneKey + " " + r.PhoneNonce)
}

func wordsOfGrant(digest []byte) []string { return fingerprintWordsOf(digest)[:grantWords] }

func mintGrantKey() (*ecdh.PrivateKey, string, error) {
	k, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, "", err
	}
	return k, spkiOf(k.PublicKey()), nil
}

func grantCodeKey(mine *ecdh.PrivateKey, theirs string, digest []byte) ([]byte, error) {
	raw := decodeBase64Url(theirs)
	if raw == nil {
		return nil, errors.New("not a key")
	}
	other, err := x25519Of(raw)
	if err != nil {
		return nil, err
	}
	shared, err := mine.ECDH(other)
	if err != nil {
		return nil, err
	}
	return hkdf.Key(sha256.New, shared, digest, grantLabel+" code", 32)
}

// sealGrantCode is the Mac's side, for tests.
func sealGrantCode(macPrivate *ecdh.PrivateKey, phoneKey string, digest []byte, code string) (string, error) {
	key, err := grantCodeKey(macPrivate, phoneKey, digest)
	if err != nil {
		return "", err
	}
	return b64u(gcmOf(key).Seal(nil, zeroIV, []byte(code), nil)), nil
}

// openGrantCode answers "" for anything that does not open with this exchange's key.
func openGrantCode(phonePrivate *ecdh.PrivateKey, macKey string, digest []byte, sealed string) string {
	box := decodeBase64Url(sealed)
	if box == nil {
		return ""
	}
	key, err := grantCodeKey(phonePrivate, macKey, digest)
	if err != nil {
		return ""
	}
	out, err := gcmOf(key).Open(nil, zeroIV, box, nil)
	if err != nil {
		return ""
	}
	return string(out)
}

// ---- the pairing link (auth-gate.ts · connectCodeFromInput)

var connectCodeShape = grantNonceShape

// connectCodeFromInput takes the code out of a pasted pairing link's fragment, or "".
func connectCodeFromInput(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" {
		return ""
	}
	hash := u.EscapedFragment()
	if !strings.Contains(hash, "code") {
		return ""
	}
	body := strings.TrimPrefix(hash, "/")
	for _, part := range strings.Split(body, "&") {
		name, value, _ := strings.Cut(part, "=")
		if formDecode(name) != "code" {
			continue
		}
		v := formDecode(value)
		if connectCodeShape.MatchString(v) {
			return v
		}
		return ""
	}
	return ""
}

// formDecode is URLSearchParams' reading of one name or value: + is a space, bad escapes stay.
func formDecode(s string) string {
	s = strings.ReplaceAll(s, "+", " ")
	if v, err := url.PathUnescape(s); err == nil {
		return v
	}
	return s
}
