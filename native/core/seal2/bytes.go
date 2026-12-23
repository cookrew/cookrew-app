// Package seal2 is cookrew-seal/2 (src/shared/seal2/spec.ts): one end-to-end
// session that the console's requests to a machine ride, over a relay that
// carries bytes it cannot read. This is the console's side of code mode (the
// connect code the machine showed on its own screen), byte for byte the TS
// implementation; tests/fixtures/seal-v2-vectors.json and the TS terminus
// (src/main/canvas-seal-terminus.ts, run in node by the tests) are its oracles.
package seal2

import (
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"regexp"
)

const (
	Label   = "cookrew-seal/2"
	Version = 2

	ModeCode   = 1
	ModeDevice = 2

	EpochRecords = 1 << 16
	SeqLimit     = 1 << 48
	RecordMax    = 256 * 1024
	FrameHead    = 5
	DataMax      = RecordMax - FrameHead

	StreamWindow = 1024 * 1024
	CreditStep   = 64 * 1024
	MaxStreams   = 64
	HighWater    = 8 * 1024 * 1024
	HardLimit    = 32 * 1024 * 1024
	PingMs       = 20_000
	SilentMs     = 90_000
	// A quiet session pings less (spec.ts · QUIET_PING_MS): a phone out of sight.
	QuietAfterMs = 60_000
	QuietGapMs   = 30_000
	QuietPingMs  = 45_000
	AckDelayMs   = 20

	FieldsMaxBytes = 64 * 1024
	FieldsMaxCount = 128
	ReasonMaxBytes = 256

	// Window and InboxBytes are canvas-seal-wire.ts · SEAL_WINDOW, SEAL_INBOX_BYTES.
	Window     = 1024
	InboxBytes = 16 * 1024 * 1024
)

// ABORT and GOAWAY codes (spec.ts · ABORT).
const (
	AbortNone        = 0
	AbortCancel      = 1
	AbortRefused     = 2
	AbortFlow        = 3
	AbortTooLarge    = 4
	AbortTimeout     = 5
	AbortInternal    = 6
	AbortBusy        = 7
	AbortProtocol    = 8
	AbortUnknownKind = 9
	AbortUpstream    = 10
	AbortEnded       = 11
)

func u16(v int) []byte    { return binary.BigEndian.AppendUint16(nil, uint16(v)) }
func u32(v uint32) []byte { return binary.BigEndian.AppendUint32(nil, v) }
func u64(v uint64) []byte { return binary.BigEndian.AppendUint64(nil, v) }

func concat(parts ...[]byte) []byte {
	n := 0
	for _, p := range parts {
		n += len(p)
	}
	out := make([]byte, 0, n)
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

func sha(parts ...[]byte) []byte {
	h := sha256.New()
	for _, p := range parts {
		h.Write(p)
	}
	return h.Sum(nil)
}

// HKDF is RFC 5869 HKDF-SHA-256, extract and expand (bytes.ts · hkdf).
func HKDF(ikm, salt []byte, info string, length int) []byte {
	out, err := hkdf.Key(sha256.New, ikm, salt, info, length)
	if err != nil {
		panic(err) // only for a length past 255 blocks, which nothing here asks
	}
	return out
}

// B64u is unpadded base64url (bytes.ts · toB64u).
func B64u(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

var b64uShape = regexp.MustCompile(`^[A-Za-z0-9_-]*$`)

// FromB64u reads base64url, only in its one canonical spelling (bytes.ts · fromB64u).
func FromB64u(s string) []byte {
	if !b64uShape.MatchString(s) {
		return nil
	}
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || B64u(b) != s {
		return nil
	}
	return b
}
