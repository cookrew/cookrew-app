package console

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"
)

// startFakeMac runs parity/oracle/fake-mac.mjs: the TS sealed terminus of
// src/main in front of a machine door and its fleet reads.
func startFakeMac(t *testing.T, config map[string]any) string {
	t.Helper()
	raw, _ := json.Marshal(config)
	cmd := exec.Command("node", "../../parity/oracle/fake-mac.mjs", string(raw))
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	cmd.Stderr = logWriter{t}
	if err := cmd.Start(); err != nil {
		t.Skipf("node: %v", err)
	}
	t.Cleanup(func() {
		in.Close()
		done := make(chan struct{})
		go func() { cmd.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			cmd.Process.Kill()
		}
	})
	line, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatalf("fake mac: %v", err)
	}
	var said struct{ Port int }
	if json.Unmarshal([]byte(line), &said) != nil || said.Port == 0 {
		t.Fatalf("fake mac said %q", line)
	}
	return fmt.Sprintf("http://127.0.0.1:%d", said.Port)
}

type logWriter struct{ t *testing.T }

func (w logWriter) Write(p []byte) (int, error) {
	w.t.Log(strings.TrimSpace(string(p)))
	return len(p), nil
}

// fakeRegistry is cookrew.dev for the console: auth requests with the device's
// proof and PKCE, sessions renewed with the key, the account's desktops, the
// device pass, and the relay at /api/m in front of the Macs.
type fakeRegistry struct {
	t          *testing.T
	srv        *httptest.Server
	authOrigin string
	username   string

	mu        sync.Mutex
	requests  map[string]*authRequest
	codes     map[string]*authRequest
	sessions  map[string]sessionRow
	nonces    map[string]bool
	desktops  []map[string]any
	macs      map[string]string // machine id → fake Mac base
	relayed   []string
	n         int
	sessionMs int64
}

type authRequest struct {
	id, challenge, state, intent string
	device                       DevicePayload
	proved                       bool
	session                      string // grant: whose session opened it
}

type sessionRow struct {
	username, deviceID string
	exp                int64
	dead               bool
}

func newFakeRegistry(t *testing.T) *fakeRegistry {
	r := &fakeRegistry{t: t, authOrigin: "https://auth.cookrew.test", username: "drej", requests: map[string]*authRequest{}, codes: map[string]*authRequest{},
		sessions: map[string]sessionRow{}, nonces: map[string]bool{}, macs: map[string]string{}, sessionMs: 15 * 60 * 1000}
	r.srv = httptest.NewServer(http.HandlerFunc(r.serve))
	t.Cleanup(r.srv.Close)
	return r
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(body)
}

func verifyP256(jwk map[string]string, message, sig []byte) bool {
	x, _ := base64.RawURLEncoding.DecodeString(jwk["x"])
	y, _ := base64.RawURLEncoding.DecodeString(jwk["y"])
	if len(sig) != 64 {
		return false
	}
	pub := &ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(x), Y: new(big.Int).SetBytes(y)}
	h := sha256.Sum256(message)
	return ecdsa.Verify(pub, h[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
}

func (r *fakeRegistry) session(req *http.Request) (string, sessionRow, bool) {
	token := strings.TrimPrefix(req.Header.Get("authorization"), "Bearer ")
	r.mu.Lock()
	defer r.mu.Unlock()
	row, ok := r.sessions[token]
	return token, row, ok && !row.dead && row.exp > time.Now().UnixMilli()
}

func (r *fakeRegistry) mint(username, deviceID string) map[string]any {
	r.n++
	token := fmt.Sprintf("sess-%d", r.n)
	exp := time.Now().UnixMilli() + r.sessionMs
	// A renewal closes the device's other sessions.
	for k, s := range r.sessions {
		if s.deviceID == deviceID {
			s.dead = true
			r.sessions[k] = s
		}
	}
	r.sessions[token] = sessionRow{username, deviceID, exp, false}
	return map[string]any{"token": token, "exp": exp, "username": username, "deviceId": deviceID}
}

// approve is the person signing in on the auth host: the code the browser comes back with.
func (r *fakeRegistry) approve(navigated string) (code, state string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	id := strings.TrimPrefix(navigated, r.authOrigin+"/authorize?request=")
	req := r.requests[id]
	if req == nil || !req.proved {
		r.t.Fatalf("approve: no proved request for %q", navigated)
	}
	r.n++
	code = fmt.Sprintf("code-%d", r.n)
	r.codes[code] = req
	return code, req.state
}

func (r *fakeRegistry) serve(w http.ResponseWriter, req *http.Request) {
	var body map[string]any
	if req.Body != nil && strings.HasPrefix(req.URL.Path, "/v2/") {
		json.NewDecoder(req.Body).Decode(&body)
	}
	p := req.URL.Path
	switch {
	case p == "/v2/auth/requests" && req.Method == "POST":
		var dev DevicePayload
		raw, _ := json.Marshal(body["device"])
		json.Unmarshal(raw, &dev)
		r.mu.Lock()
		r.n++
		ar := &authRequest{id: fmt.Sprintf("req-%d", r.n), challenge: fmt.Sprint(body["challenge"]), state: fmt.Sprint(body["state"]), device: dev}
		if body["intent"] == "grant" {
			ar.intent = "grant"
			ar.session = strings.TrimPrefix(req.Header.Get("authorization"), "Bearer ")
		}
		r.requests[ar.id] = ar
		r.mu.Unlock()
		transcript := strings.Join([]string{AuthTranscriptContext, "purpose:" + AuthTranscriptPurpose, "transaction:" + ar.id, "audience:" + r.authOrigin, "device:" + dev.ID}, "\n")
		writeJSON(w, 201, map[string]any{"request": ar.id, "authorizeUrl": r.authOrigin + "/authorize?request=" + ar.id, "transcript": transcript})
	case strings.HasPrefix(p, "/v2/auth/requests/") && strings.HasSuffix(p, "/proof"):
		id := strings.TrimSuffix(strings.TrimPrefix(p, "/v2/auth/requests/"), "/proof")
		r.mu.Lock()
		ar := r.requests[id]
		r.mu.Unlock()
		sig, _ := base64.RawURLEncoding.DecodeString(fmt.Sprint(body["signature"]))
		transcript := strings.Join([]string{AuthTranscriptContext, "purpose:" + AuthTranscriptPurpose, "transaction:" + id, "audience:" + r.authOrigin, "device:" + ar.device.ID}, "\n")
		if ar == nil || !verifyP256(ar.device.JWK, []byte(transcript), sig) {
			writeJSON(w, 401, map[string]any{"message": "That key did not sign this."})
			return
		}
		r.mu.Lock()
		ar.proved = true
		r.mu.Unlock()
		w.WriteHeader(204)
	case p == "/v2/auth/token":
		r.mu.Lock()
		ar := r.codes[fmt.Sprint(body["code"])]
		delete(r.codes, fmt.Sprint(body["code"]))
		r.mu.Unlock()
		sum := sha256.Sum256([]byte(fmt.Sprint(body["verifier"])))
		if ar == nil || base64.RawURLEncoding.EncodeToString(sum[:]) != ar.challenge {
			writeJSON(w, 401, map[string]any{"error": "bad_credentials", "message": "That code is spent."})
			return
		}
		if ar.intent == "grant" {
			if _, _, ok := r.session(req); !ok {
				writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
				return
			}
			writeJSON(w, 201, map[string]any{"grant": "the-pass", "exp": time.Now().UnixMilli() + 12*3600_000, "deviceId": ar.device.ID})
			return
		}
		r.mu.Lock()
		out := r.mint(r.username, ar.device.ID)
		r.mu.Unlock()
		writeJSON(w, 201, out)
	case p == "/v2/sessions/renew-nonce":
		r.mu.Lock()
		r.n++
		nonce := fmt.Sprintf("n%d", r.n)
		r.nonces[nonce] = true
		r.mu.Unlock()
		writeJSON(w, 200, map[string]any{"nonce": nonce})
	case p == "/v2/sessions/renew":
		r.mu.Lock()
		defer r.mu.Unlock()
		nonce, dev := fmt.Sprint(body["nonce"]), fmt.Sprint(body["device"])
		if !r.nonces[nonce] {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
			return
		}
		delete(r.nonces, nonce)
		var jwk map[string]string
		var user string
		for _, ar := range r.requests {
			if ar.device.ID == dev {
				jwk = ar.device.JWK
			}
		}
		for _, s := range r.sessions {
			if s.deviceID == dev && !s.dead {
				user = s.username
			}
		}
		sig, _ := base64.RawURLEncoding.DecodeString(fmt.Sprint(body["sig"]))
		if user == "" || jwk == nil || !verifyP256(jwk, []byte(RenewMessage(user, dev, nonce)), sig) {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
			return
		}
		writeJSON(w, 201, r.mint(user, dev))
	case p == "/v2/sessions/current" && req.Method == "DELETE":
		token := strings.TrimPrefix(req.Header.Get("authorization"), "Bearer ")
		r.mu.Lock()
		for k, s := range r.sessions {
			if k == token || s.deviceID == r.sessions[token].deviceID {
				s.dead = true
				r.sessions[k] = s
			}
		}
		r.mu.Unlock()
		w.WriteHeader(204)
	case p == "/v2/me/desktops":
		if _, _, ok := r.session(req); !ok {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
			return
		}
		r.mu.Lock()
		rows := r.desktops
		r.mu.Unlock()
		writeJSON(w, 200, rows)
	case p == "/v2/me/device-grant/options":
		writeJSON(w, 200, map[string]any{"methods": map[string]bool{"password": true, "passkey": false}, "needsPassword": false, "passkey": nil})
	case p == RelayPrefix:
		r.relay(w, req)
	default:
		writeJSON(w, 404, map[string]any{"error": "not found"})
	}
}

// relay carries a call to a Mac's line, as the registry's relay does: the
// session is the relay's and stays here; the Mac is marked as reached by it.
func (r *fakeRegistry) relay(w http.ResponseWriter, req *http.Request) {
	session := req.Header.Get(RelaySessionHeader)
	r.mu.Lock()
	row, ok := r.sessions[session]
	machine, route := req.Header.Get(RelayMachineHeader), req.Header.Get(RelayRouteHeader)
	base := r.macs[machine]
	r.relayed = append(r.relayed, route)
	r.mu.Unlock()
	if !ok || row.dead || row.exp <= time.Now().UnixMilli() {
		writeJSON(w, 401, map[string]any{"error": RelayUnauth})
		return
	}
	if RelayPathFromHeaders(machine, route) == "" {
		writeJSON(w, 400, map[string]any{"error": "bad route"})
		return
	}
	if base == "" {
		writeJSON(w, 503, map[string]any{"error": RelayNoLink})
		return
	}
	out, _ := http.NewRequestWithContext(req.Context(), req.Method, base+"/"+route, req.Body)
	for k, v := range req.Header {
		switch strings.ToLower(k) {
		case RelaySessionHeader, RelayMachineHeader, RelayRouteHeader, "content-length":
		default:
			out.Header[k] = v
		}
	}
	out.Header.Set("x-cookrew-relay", "1")
	res, err := http.DefaultTransport.RoundTrip(out)
	if err != nil {
		writeJSON(w, 502, map[string]any{"error": "the line failed"})
		return
	}
	defer res.Body.Close()
	for k, v := range res.Header {
		w.Header()[k] = v
	}
	w.WriteHeader(res.StatusCode)
	flusher, _ := w.(http.Flusher)
	buf := make([]byte, 32*1024)
	for {
		n, err := res.Body.Read(buf)
		if n > 0 {
			w.Write(buf[:n])
			if flusher != nil {
				flusher.Flush()
			}
		}
		if err != nil {
			if err != io.EOF {
				return
			}
			return
		}
	}
}
