package console

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/big"
	"regexp"
	"sync"
)

// The console is a device of the account with a key of its own (device-key.ts):
// P-256, its private half never readable by the page (in a browser, a
// non-extractable CryptoKey in IndexedDB `cookrew-device`/`keys`/`device`,
// shared with the React console), its id derived from the key.

// DevicePayload is the device as the registry and each machine's door know it.
type DevicePayload struct {
	ID   string            `json:"id"`
	Kind string            `json:"kind"`
	Name string            `json:"name"`
	JWK  map[string]string `json:"jwk"`
}

// Device is this browser's key: who it is, and its signature (ECDSA P-256,
// SHA-256, r‖s — WebCrypto's form).
type Device interface {
	Payload() DevicePayload
	Sign(message []byte) ([]byte, error)
}

// DeviceStore keeps this browser's one device.
type DeviceStore interface {
	// Load is the device kept, or nil.
	Load() (Device, error)
	// Mint makes a device and keeps it unless a usable one is kept already; it answers the one kept.
	Mint(kind, name string) (Device, error)
	Clear() error
}

// canonicalKey is what RFC 7638 hashes: the members that say which key, in order.
func canonicalKey(jwk map[string]string) ([]byte, error) {
	switch jwk["kty"] {
	case "EC":
		return json.Marshal(struct {
			Crv string `json:"crv"`
			Kty string `json:"kty"`
			X   string `json:"x"`
			Y   string `json:"y"`
		}{jwk["crv"], jwk["kty"], jwk["x"], jwk["y"]})
	case "OKP":
		return json.Marshal(struct {
			Crv string `json:"crv"`
			Kty string `json:"kty"`
			X   string `json:"x"`
		}{jwk["crv"], jwk["kty"], jwk["x"]})
	}
	return nil, errors.New("not a device key")
}

// DeviceIDFrom is device-key.ts · deviceIdFrom: the thumbprint hashed again into a version 8 UUID.
func DeviceIDFrom(jwk map[string]string) (string, error) {
	canon, err := canonicalKey(jwk)
	if err != nil {
		return "", err
	}
	thumb := sha256.Sum256(canon)
	sum := sha256.Sum256(thumb[:])
	b := sum[:16]
	b[6] = b[6]&0x0f | 0x80
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b)
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32], nil
}

var (
	phone   = regexp.MustCompile(`iPhone|Android`)
	ipad    = regexp.MustCompile(`iPad`)
	iphone  = regexp.MustCompile(`iPhone`)
	android = regexp.MustCompile(`Android`)
	firefox = regexp.MustCompile(`Firefox/`)
	edge    = regexp.MustCompile(`Edg/`)
	chrome  = regexp.MustCompile(`Chrome/`)
	safari  = regexp.MustCompile(`Safari/`)
	macos   = regexp.MustCompile(`Mac OS X`)
	windows = regexp.MustCompile(`Windows`)
	linux   = regexp.MustCompile(`Linux`)
)

// DeviceKindOf is device-key.ts · deviceKindOf.
func DeviceKindOf(ua string) string {
	if phone.MatchString(ua) {
		return "phone"
	}
	return "browser"
}

// DeviceNameOf is device-key.ts · deviceNameOf.
func DeviceNameOf(ua string) string {
	switch {
	case ipad.MatchString(ua):
		return "Console on iPad"
	case iphone.MatchString(ua):
		return "Console on iPhone"
	case android.MatchString(ua):
		return "Console on Android phone"
	}
	engine := "Browser"
	switch {
	case firefox.MatchString(ua):
		engine = "Firefox"
	case edge.MatchString(ua):
		engine = "Edge"
	case chrome.MatchString(ua):
		engine = "Chrome"
	case safari.MatchString(ua):
		engine = "Safari"
	}
	os := "this computer"
	switch {
	case macos.MatchString(ua):
		os = "macOS"
	case windows.MatchString(ua):
		os = "Windows"
	case linux.MatchString(ua):
		os = "Linux"
	}
	return "Console in " + engine + " on " + os
}

// ConsoleDevice is this browser's device: the one kept, or one minted now and kept.
func ConsoleDevice(store DeviceStore, userAgent string) (Device, error) {
	if d, err := store.Load(); err == nil && d != nil {
		return d, nil
	}
	d, err := store.Mint(DeviceKindOf(userAgent), DeviceNameOf(userAgent))
	if err != nil || d == nil {
		return nil, errors.New("this browser cannot keep a device key")
	}
	return d, nil
}

// KeyDevice is a device whose key lives in this process (tests; a desktop build of the console).
type KeyDevice struct {
	key     *ecdsa.PrivateKey
	payload DevicePayload
}

// NewKeyDevice mints a P-256 key.
func NewKeyDevice(kind, name string) (*KeyDevice, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	pub := key.PublicKey
	jwk := map[string]string{"kty": "EC", "crv": "P-256", "x": b64u(pad32(pub.X)), "y": b64u(pad32(pub.Y))}
	id, err := DeviceIDFrom(jwk)
	if err != nil {
		return nil, err
	}
	return &KeyDevice{key, DevicePayload{ID: id, Kind: kind, Name: name, JWK: jwk}}, nil
}

func pad32(n *big.Int) []byte {
	b := make([]byte, 32)
	n.FillBytes(b)
	return b
}

func (d *KeyDevice) Payload() DevicePayload { return d.payload }

// Sign is ECDSA P-256 over SHA-256, r‖s.
func (d *KeyDevice) Sign(message []byte) ([]byte, error) {
	h := sha256.Sum256(message)
	r, s, err := ecdsa.Sign(rand.Reader, d.key, h[:])
	if err != nil {
		return nil, err
	}
	return append(pad32(r), pad32(s)...), nil
}

// MemDevices keeps one KeyDevice in memory.
type MemDevices struct {
	mu   sync.Mutex
	held *KeyDevice
}

func (m *MemDevices) Load() (Device, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.held == nil {
		return nil, nil
	}
	return m.held, nil
}

func (m *MemDevices) Mint(kind, name string) (Device, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.held != nil {
		return m.held, nil
	}
	d, err := NewKeyDevice(kind, name)
	if err != nil {
		return nil, err
	}
	m.held = d
	return d, nil
}

func (m *MemDevices) Clear() error {
	m.mu.Lock()
	m.held = nil
	m.mu.Unlock()
	return nil
}

/**
 * A HOST THAT KEEPS ITS OWN KEY STORE (the phone app, 2026-12-08): the key as
 * JSON, its private half included, and back. A browser keeps the key where the
 * page cannot read it (see above); a native host seals the file itself.
 */
func (d *KeyDevice) PrivateJSON() ([]byte, error) {
	return json.Marshal(struct {
		Kind string `json:"kind"`
		Name string `json:"name"`
		D    string `json:"d"`
	}{Kind: d.payload.Kind, Name: d.payload.Name, D: b64u(pad32(d.key.D))})
}

// KeyDeviceFromJSON is PrivateJSON's other half: the same key and the same id.
func KeyDeviceFromJSON(raw []byte) (*KeyDevice, error) {
	var held struct {
		Kind string `json:"kind"`
		Name string `json:"name"`
		D    string `json:"d"`
	}
	if err := json.Unmarshal(raw, &held); err != nil {
		return nil, err
	}
	if held.Kind == "" || held.D == "" {
		return nil, errors.New("console: not a device key")
	}
	derived, err := base64.RawURLEncoding.DecodeString(held.D)
	if err != nil || len(derived) == 0 || len(derived) > 32 {
		return nil, errors.New("console: a device key is 32 bytes")
	}
	key := &ecdsa.PrivateKey{D: new(big.Int).SetBytes(derived), PublicKey: ecdsa.PublicKey{Curve: elliptic.P256()}}
	key.PublicKey.X, key.PublicKey.Y = elliptic.P256().ScalarBaseMult(derived)
	jwk := map[string]string{"kty": "EC", "crv": "P-256", "x": b64u(pad32(key.X)), "y": b64u(pad32(key.Y))}
	id, err := DeviceIDFrom(jwk)
	if err != nil {
		return nil, err
	}
	return &KeyDevice{key: key, payload: DevicePayload{ID: id, Kind: held.Kind, Name: held.Name, JWK: jwk}}, nil
}
