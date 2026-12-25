// Package consoletest is a local cookrew.dev for the console's tests: a registry
// (auth Requests with the device's proof and PKCE, Sessions renewed with the
// key, the account's Desktops, the device pass) and its relay at /api/m, in
// front of Macs that run the TS sealed terminus (parity/oracle/fake-mac.mjs).
// Never the real cookrew.dev.
package consoletest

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
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// startFakeMac runs parity/oracle/fake-mac.mjs: the TS sealed terminus of
// src/main in front of a machine door and its fleet reads.
// StartMac runs a fake Mac; config: {code, machineId, grant, fleet, gauges, sealedOnly?}. It answers its base URL.
func StartMac(t *testing.T, config map[string]any) string {
	t.Helper()
	raw, _ := json.Marshal(config)
	cmd := exec.Command("node", fakeMacScript(), string(raw))
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	cmd.Stderr = LogWriter{T: t}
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

// StartSandbox runs a fake sandbox (fake-mac.mjs with device: true): it lets in, sealed in device
// mode, any device the relay names. It answers its base URL and its own device id.
func StartSandbox(t *testing.T, config map[string]any) (base, deviceID string) {
	t.Helper()
	with := map[string]any{"device": true, "code": base64.RawURLEncoding.EncodeToString(make([]byte, 32))}
	for k, v := range config {
		with[k] = v
	}
	raw, _ := json.Marshal(with)
	cmd := exec.Command("node", fakeMacScript(), string(raw))
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	cmd.Stderr = LogWriter{T: t}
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
		t.Fatalf("fake sandbox: %v", err)
	}
	var said struct {
		Port     int
		DeviceID string
	}
	if json.Unmarshal([]byte(line), &said) != nil || said.Port == 0 || said.DeviceID == "" {
		t.Fatalf("fake sandbox said %q", line)
	}
	return fmt.Sprintf("http://127.0.0.1:%d", said.Port), said.DeviceID
}

// StartRTCMac runs a fake Mac that also has the real end of a direct link (fake-mac.mjs with
// rtc: true). It answers its base URL and the id its answers are bound to.
func StartRTCMac(t *testing.T, config map[string]any) (base, deviceID string) {
	t.Helper()
	with := map[string]any{"rtc": true}
	for k, v := range config {
		with[k] = v
	}
	raw, _ := json.Marshal(with)
	cmd := exec.Command("node", fakeMacScript(), string(raw))
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	cmd.Stderr = LogWriter{T: t}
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
	var said struct {
		Port      int
		RTCDevice string `json:"rtcDevice"`
	}
	if json.Unmarshal([]byte(line), &said) != nil || said.Port == 0 || said.RTCDevice == "" {
		t.Fatalf("fake mac said %q", line)
	}
	return fmt.Sprintf("http://127.0.0.1:%d", said.Port), said.RTCDevice
}

// LogWriter logs a process's output into the test.
type LogWriter struct{ T *testing.T }

func (w LogWriter) Write(p []byte) (int, error) {
	w.T.Log(strings.TrimSpace(string(p)))
	return len(p), nil
}

// Registry is cookrew.dev for the console: auth Requests with the device's
// proof and PKCE, Sessions renewed with the key, the account's Desktops, the
// device pass, and the relay at /api/m in front of the Macs.
type Registry struct {
	// Rooms is GET /v2/me/rooms (shared/rooms.ts · RoomView rows); GuestPasses the passes minted, "user→owner/device".
	Rooms       []map[string]any
	GuestPasses []string
	t           *testing.T
	Srv         *httptest.Server
	AuthOrigin  string
	Username    string
	// SignInPass: a sign-in comes back holding the device pass, as the real registry's
	// password sign-in does since 2026-12-04 (auth-finish.ts · consolePass).
	SignInPass bool

	Mu       sync.Mutex
	Requests map[string]*authRequest
	Codes    map[string]*authRequest
	Sessions map[string]SessionRow
	Nonces   map[string]bool
	Desktops []map[string]any
	// DesktopsDown: the list of machines answers 503.
	DesktopsDown bool
	Macs         map[string]string // machine id → fake Mac base
	Relayed      []string
	// Push is what the registry says about notifications (console-push.ts): off
	// at the registry (no key), the key it hands out, the browsers it tells.
	Push struct {
		Off  bool
		Key  string
		Rows []map[string]any
	}
	// Providers and Orders are the cloud sandboxes it offers and this user's orders (shared/cloud-sandboxes.ts).
	Providers []map[string]any
	Orders    []map[string]any

	// Rooms is also what GET /v2/me/rooms answers (shared/rooms.ts · RoomView): the rooms this account owns or
	// is a member of, nil for a registry that says nothing (console/SelectedSandbox.tsx reads them).
	n         int
	SessionMs int64
}

type authRequest struct {
	id, challenge, state, intent string
	device                       devicePayload
	proved                       bool
	session                      string // grant: whose session opened it
}

// SessionRow is a session the registry made.
type SessionRow struct {
	Username, DeviceID string
	Exp                int64
	Dead               bool
}

func NewRegistry(t *testing.T) *Registry {
	r := &Registry{t: t, AuthOrigin: "https://auth.cookrew.test", Username: "drej", Requests: map[string]*authRequest{}, Codes: map[string]*authRequest{},
		Sessions: map[string]SessionRow{}, Nonces: map[string]bool{}, Macs: map[string]string{}, SessionMs: 15 * 60 * 1000}
	r.Srv = httptest.NewServer(http.HandlerFunc(r.serve))
	t.Cleanup(r.Srv.Close)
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

func (r *Registry) session(req *http.Request) (string, SessionRow, bool) {
	token := strings.TrimPrefix(req.Header.Get("authorization"), "Bearer ")
	r.Mu.Lock()
	defer r.Mu.Unlock()
	row, ok := r.Sessions[token]
	return token, row, ok && !row.Dead && row.Exp > time.Now().UnixMilli()
}

func (r *Registry) mint(username, deviceID string) map[string]any {
	r.n++
	token := fmt.Sprintf("sess-%d", r.n)
	exp := time.Now().UnixMilli() + r.SessionMs
	// A renewal closes the device's other sessions.
	for k, s := range r.Sessions {
		if s.DeviceID == deviceID {
			s.Dead = true
			r.Sessions[k] = s
		}
	}
	r.Sessions[token] = SessionRow{username, deviceID, exp, false}
	return map[string]any{"token": token, "exp": exp, "username": username, "deviceId": deviceID}
}

// Approve is the person signing in on the auth host: the code the browser comes back with.
func (r *Registry) Approve(navigated string) (code, state string) {
	r.Mu.Lock()
	defer r.Mu.Unlock()
	id := strings.TrimPrefix(navigated, r.AuthOrigin+"/authorize?request=")
	req := r.Requests[id]
	if req == nil || !req.proved {
		r.t.Fatalf("approve: no proved request for %q", navigated)
	}
	r.n++
	code = fmt.Sprintf("code-%d", r.n)
	r.Codes[code] = req
	return code, req.state
}

func (r *Registry) serve(w http.ResponseWriter, req *http.Request) {
	var body map[string]any
	if req.Body != nil && strings.HasPrefix(req.URL.Path, "/v2/") {
		json.NewDecoder(req.Body).Decode(&body)
	}
	p := req.URL.Path
	switch {
	case p == "/v2/auth/requests" && req.Method == "POST":
		var dev devicePayload
		raw, _ := json.Marshal(body["device"])
		json.Unmarshal(raw, &dev)
		r.Mu.Lock()
		r.n++
		ar := &authRequest{id: fmt.Sprintf("req-%d", r.n), challenge: fmt.Sprint(body["challenge"]), state: fmt.Sprint(body["state"]), device: dev}
		if body["intent"] == "grant" {
			ar.intent = "grant"
			ar.session = strings.TrimPrefix(req.Header.Get("authorization"), "Bearer ")
		}
		r.Requests[ar.id] = ar
		r.Mu.Unlock()
		transcript := strings.Join([]string{authContext, "purpose:" + authPurpose, "transaction:" + ar.id, "audience:" + r.AuthOrigin, "device:" + dev.ID}, "\n")
		writeJSON(w, 201, map[string]any{"request": ar.id, "authorizeUrl": r.AuthOrigin + "/authorize?request=" + ar.id, "transcript": transcript})
	case strings.HasPrefix(p, "/v2/auth/requests/") && strings.HasSuffix(p, "/proof"):
		id := strings.TrimSuffix(strings.TrimPrefix(p, "/v2/auth/requests/"), "/proof")
		r.Mu.Lock()
		ar := r.Requests[id]
		r.Mu.Unlock()
		sig, _ := base64.RawURLEncoding.DecodeString(fmt.Sprint(body["signature"]))
		transcript := strings.Join([]string{authContext, "purpose:" + authPurpose, "transaction:" + id, "audience:" + r.AuthOrigin, "device:" + ar.device.ID}, "\n")
		if ar == nil || !verifyP256(ar.device.JWK, []byte(transcript), sig) {
			writeJSON(w, 401, map[string]any{"message": "That key did not sign this."})
			return
		}
		r.Mu.Lock()
		ar.proved = true
		r.Mu.Unlock()
		w.WriteHeader(204)
	case p == "/v2/auth/token":
		r.Mu.Lock()
		ar := r.Codes[fmt.Sprint(body["code"])]
		delete(r.Codes, fmt.Sprint(body["code"]))
		r.Mu.Unlock()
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
		r.Mu.Lock()
		out := r.mint(r.Username, ar.device.ID)
		r.Mu.Unlock()
		// SIGNING IN IS THE PROOF (registry auth-finish.ts · consolePass, owner 2026-12-04): a
		// console sign-in that typed the password comes back holding this key's device pass.
		if r.SignInPass {
			out["pass"] = map[string]any{"grant": "the-pass", "exp": time.Now().UnixMilli() + 12*3600_000, "deviceId": ar.device.ID}
		}
		writeJSON(w, 201, out)
	case p == "/v2/sessions/renew-nonce":
		r.Mu.Lock()
		r.n++
		nonce := fmt.Sprintf("n%d", r.n)
		r.Nonces[nonce] = true
		r.Mu.Unlock()
		writeJSON(w, 200, map[string]any{"nonce": nonce})
	case p == "/v2/sessions/renew":
		r.Mu.Lock()
		defer r.Mu.Unlock()
		nonce, dev := fmt.Sprint(body["nonce"]), fmt.Sprint(body["device"])
		if !r.Nonces[nonce] {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
			return
		}
		delete(r.Nonces, nonce)
		var jwk map[string]string
		var user string
		for _, ar := range r.Requests {
			if ar.device.ID == dev {
				jwk = ar.device.JWK
			}
		}
		for _, s := range r.Sessions {
			if s.DeviceID == dev && !s.Dead {
				user = s.Username
			}
		}
		sig, _ := base64.RawURLEncoding.DecodeString(fmt.Sprint(body["sig"]))
		if user == "" || jwk == nil || !verifyP256(jwk, []byte("cookrew-renew/1 "+user+" "+dev+" "+nonce), sig) {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
			return
		}
		writeJSON(w, 201, r.mint(user, dev))
	case p == "/v2/sessions/current" && req.Method == "DELETE":
		token := strings.TrimPrefix(req.Header.Get("authorization"), "Bearer ")
		r.Mu.Lock()
		for k, s := range r.Sessions {
			if k == token || s.DeviceID == r.Sessions[token].DeviceID {
				s.Dead = true
				r.Sessions[k] = s
			}
		}
		r.Mu.Unlock()
		w.WriteHeader(204)
	case p == "/v2/me/rooms":
		// The rooms this account is in (shared/rooms.ts · RoomView): set by the test.
		if _, _, ok := r.session(req); !ok {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
			return
		}
		r.Mu.Lock()
		rooms := append([]map[string]any{}, r.Rooms...)
		r.Mu.Unlock()
		writeJSON(w, 200, map[string]any{"rooms": rooms})
	case p == "/v2/guest-pass" && req.Method == "POST":
		// A pass into a room as a guest (account-v2.ts · guestPass); the fake sandbox takes any.
		if _, row, ok := r.session(req); !ok {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
		} else {
			// The body was read once, as every /v2/ call's is (serve's prelude).
			owner, _ := body["owner"].(string)
			device, _ := body["deviceId"].(string)
			asked := struct{ Owner, DeviceID string }{owner, device}
			r.Mu.Lock()
			r.GuestPasses = append(r.GuestPasses, row.Username+"→"+asked.Owner+"/"+asked.DeviceID)
			r.Mu.Unlock()
			writeJSON(w, 200, map[string]any{"pass": "pass-" + asked.DeviceID, "exp": time.Now().Add(10 * time.Minute).UnixMilli()})
		}
	case p == "/v2/me/desktops":
		if _, _, ok := r.session(req); !ok {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
			return
		}
		r.Mu.Lock()
		rows, down := r.Desktops, r.DesktopsDown
		r.Mu.Unlock()
		if down {
			writeJSON(w, 503, map[string]any{"error": "unavailable"})
			return
		}
		writeJSON(w, 200, rows)
	case p == "/v2/me/rooms" && req.Method == "GET":
		if _, _, ok := r.session(req); !ok {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
			return
		}
		r.Mu.Lock()
		rooms := append([]map[string]any{}, r.Rooms...)
		r.Mu.Unlock()
		writeJSON(w, 200, map[string]any{"rooms": rooms})
	case p == "/v2/providers" && req.Method == "GET":
		r.Mu.Lock()
		rows := append([]map[string]any{}, r.Providers...)
		r.Mu.Unlock()
		writeJSON(w, 200, map[string]any{"providers": rows})
	case p == "/v2/me/cloud-sandboxes" && req.Method == "POST":
		// An order: Sandbox <n>, starting on the provider asked for; listed from now on.
		provider, _ := body["provider"].(string) // the body was read once, in serve's prelude
		r.Mu.Lock()
		n := len(r.Orders) + 1
		made := map[string]any{"id": fmt.Sprintf("ord-%d", n), "user": "drej", "provider": map[string]any{"account": "cookrew-cloud", "deviceId": provider},
			"name": fmt.Sprintf("Sandbox %d", n), "firstTask": nil, "state": "starting", "deviceId": nil, "error": nil,
			"createdAt": 1795000000000, "endsAt": 1795086400000}
		r.Orders = append(r.Orders, made)
		r.Mu.Unlock()
		writeJSON(w, 201, made)
	case p == "/v2/me/cloud-sandboxes" && req.Method == "GET":
		r.Mu.Lock()
		rows := append([]map[string]any{}, r.Orders...)
		r.Mu.Unlock()
		writeJSON(w, 200, map[string]any{"orders": rows})
	case p == "/v2/me/device-grant/options":
		writeJSON(w, 200, map[string]any{"methods": map[string]bool{"password": true, "passkey": false}, "needsPassword": false, "passkey": nil})
	case p == "/v2/me/push/key" && req.Method == "GET":
		r.Mu.Lock()
		off, key := r.Push.Off, r.Push.Key
		r.Mu.Unlock()
		if off || key == "" {
			writeJSON(w, 404, map[string]any{"error": "push_off"})
			return
		}
		writeJSON(w, 200, map[string]any{"publicKey": key})
	case p == "/v2/me/push/subscriptions/mine" && req.Method == "GET":
		if _, _, ok := r.session(req); !ok {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
			return
		}
		r.Mu.Lock()
		rows := append([]map[string]any{}, r.Push.Rows...)
		r.Mu.Unlock()
		if rows == nil {
			rows = []map[string]any{}
		}
		writeJSON(w, 200, rows)
	case strings.HasPrefix(p, "/v2/me/push/subscriptions/") && req.Method == "DELETE":
		if _, _, ok := r.session(req); !ok {
			writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
			return
		}
		id := strings.TrimPrefix(p, "/v2/me/push/subscriptions/")
		r.Mu.Lock()
		var kept []map[string]any
		for _, row := range r.Push.Rows {
			if row["id"] != id {
				kept = append(kept, row)
			}
		}
		r.Push.Rows = kept
		r.Mu.Unlock()
		w.WriteHeader(204)
	case p == "/api/m":
		r.relay(w, req)
	case strings.HasPrefix(p, "/api/m/"):
		// The relay's path form (machine-relay.ts · machineRelayPath), as a Mac's own main sends it
		// (account-v2.ts · relayed): the machine and its route in the path, the same checks.
		machine, route, _ := strings.Cut(strings.TrimPrefix(p, "/api/m/"), "/")
		if req.URL.RawQuery != "" {
			route += "?" + req.URL.RawQuery
		}
		req.Header.Set("x-cookrew-machine", strings.ToLower(machine))
		req.Header.Set("x-cookrew-route", route)
		r.relay(w, req)
	default:
		writeJSON(w, 404, map[string]any{"error": "not found"})
	}
}

// relay carries a call to a Mac's line, as the registry's relay does: the
// session is the relay's and stays here; the Mac is marked as reached by it.
func (r *Registry) relay(w http.ResponseWriter, req *http.Request) {
	session := req.Header.Get("x-cookrew-session")
	r.Mu.Lock()
	row, ok := r.Sessions[session]
	machine, route := req.Header.Get("x-cookrew-machine"), req.Header.Get("x-cookrew-route")
	base := r.Macs[machine]
	r.Relayed = append(r.Relayed, route)
	r.Mu.Unlock()
	if !ok || row.Dead || row.Exp <= time.Now().UnixMilli() {
		writeJSON(w, 401, map[string]any{"error": "unauthenticated"})
		return
	}
	if !relayable(machine, route) {
		writeJSON(w, 400, map[string]any{"error": "bad route"})
		return
	}
	if base == "" {
		writeJSON(w, 503, map[string]any{"error": "no_link"})
		return
	}
	out, _ := http.NewRequestWithContext(req.Context(), req.Method, base+"/"+route, req.Body)
	for k, v := range req.Header {
		switch strings.ToLower(k) {
		case "x-cookrew-session", "x-cookrew-machine", "x-cookrew-route", "content-length":
		default:
			out.Header[k] = v
		}
	}
	out.Header.Set("x-cookrew-relay", "1")
	// The relay names the caller from its session, down the line (relay-device.ts, seal-proof.ts):
	// fake-mac.mjs takes "x-test-line" for the line's own marker.
	out.Header.Set("x-cookrew-device", row.DeviceID)
	out.Header.Set("x-test-line", "1")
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

const (
	authContext = "cookrew-auth/device-transaction/v1"
	authPurpose = "authenticate-device"
)

type devicePayload struct {
	ID   string            `json:"id"`
	Kind string            `json:"kind"`
	Name string            `json:"name"`
	JWK  map[string]string `json:"jwk"`
}

var (
	machineID  = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	routeChars = regexp.MustCompile(`^[\x21-\x22\x24-\x7e]+$`)
)

// relayable is the relay's own check of a machine and route (machine-relay.ts · relayPathFromHeaders, roughly).
func relayable(machine, route string) bool {
	return machineID.MatchString(machine) && route != "" && len(route) <= 4096 && routeChars.MatchString(route) &&
		(strings.HasPrefix(route, "api/") || strings.HasPrefix(route, "~seal/")) && !strings.Contains(route, "..")
}

// fakeMacScript is parity/oracle/fake-mac.mjs, wherever the test runs from.
func fakeMacScript() string {
	_, here, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(here), "../../../parity/oracle/fake-mac.mjs")
}

// URL is the registry's API origin (the relay is at URL + "/api/m").
func (r *Registry) URL() string { return r.Srv.URL }
