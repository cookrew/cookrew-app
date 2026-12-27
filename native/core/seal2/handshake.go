package seal2

import (
	"crypto/ecdh"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"sync"
	"time"
)

// Code mode (handshake.ts): the console and its Mac, on the connect code the
// Mac showed on its own screen. Whoever holds the code is the other end; the
// carrier never sees it.

const (
	CodeBytes = 32
	idBytes   = 16
	v1IDLabel = "cookrew-canvas-seal/1 id"
)

// CodeHello is the initiator's first word: v1's shape, offering v2.
type CodeHello struct {
	V  int    `json:"v"`
	Vs []int  `json:"vs"`
	ID string `json:"id"`
	E  string `json:"e"`
}

// Accept is the responder's answer.
type Accept struct {
	V     int    `json:"v"`
	E     string `json:"e"`
	Proof string `json:"proof"`
}

// Finish is the initiator's proof; in device mode, with its device's signature.
type Finish struct {
	Proof string `json:"proof"`
	Sig   string `json:"sig,omitempty"`
}

// CodeID is the id a code is looked up by: HKDF(code, "", "cookrew-canvas-seal/1 id", 16).
func CodeID(code []byte) []byte { return HKDF(code, nil, v1IDLabel, idBytes) }

type schedule struct {
	transcript  []byte
	sessionID   string
	toResponder []byte
	toInitiator []byte
	confirm     []byte
}

func newSchedule(ikm []byte, mode int, offered []int, context, initiator, responder []byte) schedule {
	vs := make([]byte, len(offered))
	for i, v := range offered {
		vs[i] = byte(v)
	}
	th := sha([]byte(Label), []byte{0, byte(mode), Version, byte(len(offered))}, vs, context, initiator, responder)
	keys := HKDF(ikm, th, Label+" keys", 96)
	return schedule{th, B64u(th[:idBytes]), keys[:32], keys[32:64], keys[64:]}
}

func (s schedule) prove(who string) string {
	m := hmac.New(sha256.New, s.confirm)
	m.Write([]byte(who))
	m.Write(s.transcript)
	return B64u(m.Sum(nil))
}

func (s schedule) check(who, proof string) bool {
	raw := FromB64u(proof)
	if len(raw) != 32 {
		return false
	}
	return hmac.Equal(raw, FromB64u(s.prove(who)))
}

func ephemeral(fixed []byte) (*ecdh.PrivateKey, error) {
	if fixed == nil {
		return ecdh.X25519().GenerateKey(rand.Reader)
	}
	return ecdh.X25519().NewPrivateKey(fixed)
}

// shared is X25519, nil for a key that is not one or a low-order one.
func shared(mine *ecdh.PrivateKey, theirs []byte) []byte {
	if len(theirs) != 32 {
		return nil
	}
	pub, err := ecdh.X25519().NewPublicKey(theirs)
	if err != nil {
		return nil
	}
	s, err := mine.ECDH(pub)
	if err != nil {
		return nil
	}
	return s
}

// CodeHandshake is the console's side of one code-mode handshake.
type CodeHandshake struct {
	Hello CodeHello

	code []byte
	id   []byte
	mine *ecdh.PrivateKey

	mu   sync.Mutex
	done *Started
}

// Started is a finished handshake: the session, and the proof to send.
type Started struct {
	Session *Session
	Finish  Finish
	// Trips is how long its POSTs took, each small and alone on the line: the first the link knows of it (ahead.go).
	Trips []time.Duration
}

// StartCode opens a handshake on a 32-byte code. ephemeral fixes the key (the vectors); nil draws one.
func StartCode(code, fixed []byte) (*CodeHandshake, error) {
	if len(code) != CodeBytes {
		return nil, errors.New("a connect code is 32 bytes")
	}
	mine, err := ephemeral(fixed)
	if err != nil {
		return nil, err
	}
	id := CodeID(code)
	return &CodeHandshake{
		Hello: CodeHello{V: 1, Vs: []int{Version}, ID: B64u(id), E: B64u(mine.PublicKey().Bytes())},
		code:  append([]byte(nil), code...), id: id, mine: mine,
	}, nil
}

// FinishWith reads the answer: the session, or nil when it does not prove the
// code (or is v1, which this client does not speak: a v1 answer is no session).
func (h *CodeHandshake) FinishWith(raw json.RawMessage) *Started {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.done != nil {
		return h.done
	}
	var a struct {
		V     *int    `json:"v"`
		E     *string `json:"e"`
		Proof any     `json:"proof"`
	}
	if json.Unmarshal(raw, &a) != nil || a.V == nil || *a.V != Version || a.E == nil {
		return nil
	}
	theirs := FromB64u(*a.E)
	secret := shared(h.mine, theirs)
	if theirs == nil || secret == nil {
		return nil
	}
	s := newSchedule(concat(secret, h.code), ModeCode, []int{Version}, h.id, h.mine.PublicKey().Bytes(), theirs)
	proof, ok := a.Proof.(string)
	if !ok || !s.check("responder", proof) {
		return nil
	}
	h.done = &Started{Session: NewSession(s.sessionID, s.toResponder, s.toInitiator, ToResponder), Finish: Finish{Proof: s.prove("initiator")}}
	return h.done
}

// Accepted is the Mac's side of a v2 code hello (for tests and fakes).
type Accepted struct {
	Accept  Accept
	Session *Session
	sched   schedule
}

// Confirm checks the initiator's proof.
func (a *Accepted) Confirm(f Finish) bool { return a.sched.check("initiator", f.Proof) }

// AcceptCode is handshake.ts · acceptCodeHandshake: nil for a hello it cannot read.
func AcceptCode(code []byte, hello CodeHello, fixed []byte) *Accepted {
	if len(code) != CodeBytes || hello.V != 1 {
		return nil
	}
	has := false
	for _, v := range hello.Vs {
		has = has || v == Version
	}
	if !has || len(hello.Vs) < 1 || len(hello.Vs) > 8 {
		return nil
	}
	id := FromB64u(hello.ID)
	if id == nil || !hmac.Equal(id, CodeID(code)) {
		return nil
	}
	mine, err := ephemeral(fixed)
	if err != nil {
		return nil
	}
	theirs := FromB64u(hello.E)
	secret := shared(mine, theirs)
	if theirs == nil || secret == nil {
		return nil
	}
	s := newSchedule(concat(secret, code), ModeCode, hello.Vs, id, theirs, mine.PublicKey().Bytes())
	return &Accepted{
		Accept:  Accept{V: Version, E: B64u(mine.PublicKey().Bytes()), Proof: s.prove("responder")},
		Session: NewSession(s.sessionID, s.toInitiator, s.toResponder, ToInitiator),
		sched:   s,
	}
}
