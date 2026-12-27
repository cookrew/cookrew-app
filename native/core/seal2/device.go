package seal2

import (
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"sync"
)

// Device mode (handshake.ts · startDeviceHandshake), the dialling side: the console proves
// its own device key (P-256, console/device.go), and the machine dialled answers with its
// Ed25519 account key, whose id must be the very one dialled. No code is held: a sandbox
// lets the account's devices in on the relay's word (seal-device.ts · relayVouches).

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// DeviceHello is the dialling device's first word.
type DeviceHello struct {
	V    int               `json:"v"`
	Vs   []int             `json:"vs"`
	Mode string            `json:"mode"`
	From string            `json:"from"`
	To   string            `json:"to"`
	JWK  map[string]string `json:"jwk"`
	E    string            `json:"e"`
}

// DeviceSigner is the console's device: its id, its public key, and its signature
// (P-256, SHA-256, r‖s, as console.Device signs).
type DeviceSigner struct {
	ID   string
	JWK  map[string]string
	Sign func(message []byte) ([]byte, error)
}

// DeviceHandshake is the console's side of one device-mode handshake.
type DeviceHandshake struct {
	Hello DeviceHello

	self DeviceSigner
	to   string
	mine *ecdh.PrivateKey

	mu   sync.Mutex
	done *Started
}

// thumbprint is RFC 7638 over the members that say which key, in their order (handshake.ts · thumbprintOf).
func thumbprint(jwk map[string]string) ([]byte, error) {
	var canon []byte
	switch {
	case jwk["kty"] == "EC" && jwk["crv"] == "P-256" && len(FromB64u(jwk["x"])) == 32 && len(FromB64u(jwk["y"])) == 32:
		canon, _ = json.Marshal(struct {
			Crv string `json:"crv"`
			Kty string `json:"kty"`
			X   string `json:"x"`
			Y   string `json:"y"`
		}{jwk["crv"], jwk["kty"], jwk["x"], jwk["y"]})
	case jwk["kty"] == "OKP" && jwk["crv"] == "Ed25519" && len(FromB64u(jwk["x"])) == 32:
		canon, _ = json.Marshal(struct {
			Crv string `json:"crv"`
			Kty string `json:"kty"`
			X   string `json:"x"`
		}{jwk["crv"], jwk["kty"], jwk["x"]})
	default:
		return nil, errors.New("not a device key")
	}
	return sha(canon), nil
}

// DeviceIDOf is the account device id of a key (handshake.ts · deviceIdOf).
func DeviceIDOf(jwk map[string]string) (string, error) {
	thumb, err := thumbprint(jwk)
	if err != nil {
		return "", err
	}
	b := sha(thumb)[:16]
	b[6] = b[6]&0x0f | 0x80
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b)
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32], nil
}

func uuidBytes(id string) []byte {
	b, _ := hex.DecodeString(strings.ReplaceAll(id, "-", ""))
	return b
}

// deviceSigned is what a device signs: the transcript, in its role's name.
func deviceSigned(who string, transcript []byte) []byte {
	return []byte(Label + " " + who + "\n" + B64u(transcript))
}

// StartDevice opens a device-mode handshake to the machine `to`. fixed fixes the ephemeral key (tests); nil draws one.
func StartDevice(self DeviceSigner, to string, fixed []byte) (*DeviceHandshake, error) {
	to = strings.ToLower(to)
	if !uuidShape.MatchString(to) || !uuidShape.MatchString(self.ID) || self.Sign == nil {
		return nil, errors.New("not a device")
	}
	if id, err := DeviceIDOf(self.JWK); err != nil || id != self.ID {
		return nil, errors.New("not a device")
	}
	mine, err := ephemeral(fixed)
	if err != nil {
		return nil, err
	}
	return &DeviceHandshake{
		Hello: DeviceHello{V: Version, Vs: []int{Version}, Mode: "device", From: self.ID, To: to, JWK: self.JWK, E: B64u(mine.PublicKey().Bytes())},
		self:  self, to: to, mine: mine,
	}, nil
}

// FinishWith reads the answer: the session and the finish to send, or nil when the answer is
// not signed by the machine dialled or does not prove the transcript.
func (h *DeviceHandshake) FinishWith(raw json.RawMessage) *Started {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.done != nil {
		return h.done
	}
	var a struct {
		V     *int              `json:"v"`
		E     *string           `json:"e"`
		Proof any               `json:"proof"`
		JWK   map[string]string `json:"jwk"`
		Sig   *string           `json:"sig"`
	}
	if json.Unmarshal(raw, &a) != nil || a.V == nil || *a.V != Version || a.E == nil || a.Sig == nil {
		return nil
	}
	// Only an Ed25519 desktop key answers, and only the one the dialled id is made from.
	theirKey := map[string]string{"kty": "OKP", "crv": "Ed25519", "x": a.JWK["x"]}
	if a.JWK["kty"] != "OKP" || a.JWK["crv"] != "Ed25519" {
		return nil
	}
	if id, err := DeviceIDOf(theirKey); err != nil || id != h.to {
		return nil
	}
	theirs := FromB64u(*a.E)
	secret := shared(h.mine, theirs)
	if theirs == nil || secret == nil {
		return nil
	}
	mineThumb, err1 := thumbprint(h.self.JWK)
	theirThumb, err2 := thumbprint(theirKey)
	if err1 != nil || err2 != nil {
		return nil
	}
	context := concat(uuidBytes(h.self.ID), uuidBytes(h.to), mineThumb, theirThumb)
	s := newSchedule(secret, ModeDevice, []int{Version}, context, h.mine.PublicKey().Bytes(), theirs)
	proof, ok := a.Proof.(string)
	if !ok || !s.check("responder", proof) {
		return nil
	}
	sig := FromB64u(*a.Sig)
	if sig == nil || !ed25519.Verify(ed25519.PublicKey(FromB64u(theirKey["x"])), deviceSigned("responder", s.transcript), sig) {
		return nil
	}
	mineSig, err := h.self.Sign(deviceSigned("initiator", s.transcript))
	if err != nil {
		return nil
	}
	h.done = &Started{Session: NewSession(s.sessionID, s.toResponder, s.toInitiator, ToResponder), Finish: Finish{Proof: s.prove("initiator"), Sig: B64u(mineSig)}}
	return h.done
}

// HandshakeDevice opens a device-mode session to machine `to` over the carrier (seal-peers.ts · dial).
func HandshakeDevice(ctx context.Context, k Carrier, self DeviceSigner, to string) (*Started, error) {
	h, err := StartDevice(self, to, nil)
	if err != nil {
		return nil, err
	}
	return shake(ctx, k, h.Hello, h.FinishWith, "device")
}
