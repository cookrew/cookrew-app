package console

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

// Answer is a registry's answer: status 0 is "did not arrive".
type Answer struct {
	Status int
	Body   json.RawMessage
}

// Registry is one call at the registry's API origin. It never fails for an HTTP status.
type Registry func(ctx context.Context, method, path string, body any, headers map[string]string) Answer

// RegistryAnswerTimeout is console-wiring.ts · REGISTRY_ANSWER_MS.
const RegistryAnswerTimeout = 20 * time.Second

// RegistryAt is console-wiring.ts · registryAt: JSON at the API origin, no cookie.
func RegistryAt(origin string, client *http.Client) Registry {
	if client == nil {
		client = http.DefaultClient
	}
	return func(ctx context.Context, method, path string, body any, headers map[string]string) Answer {
		ctx, cancel := context.WithTimeout(ctx, RegistryAnswerTimeout)
		defer cancel()
		var reader io.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			if err != nil {
				return Answer{}
			}
			reader = bytes.NewReader(raw)
		}
		req, err := http.NewRequestWithContext(ctx, method, origin+path, reader)
		if err != nil {
			return Answer{}
		}
		if body != nil {
			req.Header.Set("content-type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		res, err := client.Do(req)
		if err != nil {
			return Answer{}
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
		if res.StatusCode == http.StatusNoContent || !json.Valid(raw) {
			raw = nil
		}
		return Answer{Status: res.StatusCode, Body: raw}
	}
}

func bearer(token string) map[string]string {
	return map[string]string{"authorization": "Bearer " + token}
}

// Auth transcripts (shared/auth-site.ts).
const (
	AuthTranscriptContext = "cookrew-auth/device-transaction/v1"
	AuthTranscriptPurpose = "authenticate-device"
)

// IsAuthTranscript is auth-site.ts · isAuthTranscript.
func IsAuthTranscript(transcript, request, audience, deviceID string) bool {
	lines := strings.Split(transcript, "\n")
	has := func(s string) bool {
		for _, l := range lines {
			if l == s {
				return true
			}
		}
		return false
	}
	return len(lines) >= 2 && lines[0] == AuthTranscriptContext && lines[1] == "purpose:"+AuthTranscriptPurpose &&
		has("transaction:"+request) && (audience == "" || has("audience:"+audience)) && (deviceID == "" || has("device:"+deviceID))
}

// RenewMessage is shared/session-renew.ts · renewMessage, the registry's own string.
func RenewMessage(username, deviceID, nonce string) string {
	return "cookrew-renew/1 " + username + " " + deviceID + " " + nonce
}

func sha256Sum(b []byte) []byte {
	s := sha256.Sum256(b)
	return s[:]
}
