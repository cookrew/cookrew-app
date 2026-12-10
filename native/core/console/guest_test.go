package console

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const guestSandbox = "5c0ffee0-1234-4abc-9def-0123456789ab"

// guestRig is a page signed in as a member: a registry that mints passes, a relay that
// hands each call to the room's sandbox, which checks the proof as the room's door does.
type guestRig struct {
	mu      sync.Mutex
	minted  int
	asked   []string
	refuse  int // the next n calls answer 401 (a pass the room no longer takes)
	srv     *httptest.Server
	g       *GuestRelay
	dev     *KeyDevice
	session string
}

func newGuestRig(t *testing.T) *guestRig {
	t.Helper()
	dev, err := NewKeyDevice("browser", "Chrome on Mac")
	if err != nil {
		t.Fatal(err)
	}
	r := &guestRig{dev: dev, session: "sess-1"}
	r.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		r.mu.Lock()
		defer r.mu.Unlock()
		if req.URL.Path != RelayPrefix || req.Header.Get(RelayMachineHeader) != guestSandbox || req.Header.Get(RelaySessionHeader) != r.session {
			http.Error(w, `{"error":"not the relay's one address"}`, 400)
			return
		}
		route := req.Header.Get(RelayRouteHeader)
		r.asked = append(r.asked, req.Method+" "+route+" "+req.Header.Get("Authorization"))
		if !r.verify(req.Method, route, req.Header.Get(GuestProofHeader)) {
			http.Error(w, `{"error":"bad proof"}`, 401)
			return
		}
		if r.refuse > 0 {
			r.refuse--
			http.Error(w, `{"error":"This room is for its members."}`, 401)
			return
		}
		body, _ := io.ReadAll(req.Body)
		json.NewEncoder(w).Encode(map[string]string{"route": route, "body": string(body)})
	}))
	t.Cleanup(r.srv.Close)
	registry := func(_ context.Context, method, path string, body any, headers map[string]string) Answer {
		r.mu.Lock()
		defer r.mu.Unlock()
		in, _ := body.(map[string]string)
		if method != "POST" || path != "/v2/guest-pass" || headers["authorization"] != "Bearer "+r.session || in["deviceId"] != guestSandbox || in["owner"] != "mira" {
			return Answer{Status: 401}
		}
		r.minted++
		raw, _ := json.Marshal(map[string]any{"pass": "pass-" + string(rune('0'+r.minted)), "exp": time.Now().Add(10 * time.Minute).UnixMilli()})
		return Answer{Status: 201, Body: raw}
	}
	relay := &Relay{APIOrigin: r.srv.URL, Session: func() string { return r.session }, Kept: &MemKV{}}
	r.g = &GuestRelay{Room: GuestRoom{Owner: "mira", DeviceID: guestSandbox}, Relay: relay, Registry: registry,
		Session: func(context.Context) string { return r.session },
		Device:  func(context.Context) (Device, error) { return dev, nil }}
	return r
}

// verify is the room's door's check (guest-gate.ts): the key in the proof signed this method, path and moment.
func (r *guestRig) verify(method, route, header string) bool {
	parts := strings.Split(header, ".")
	if len(parts) != 3 {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	var jwk map[string]string
	if err != nil || json.Unmarshal(raw, &jwk) != nil || jwk["x"] != r.dev.payload.JWK["x"] {
		return false
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(sig) != 64 {
		return false
	}
	var at int64
	for _, c := range parts[0] {
		at = at*10 + int64(c-'0')
	}
	x, _ := base64.RawURLEncoding.DecodeString(jwk["x"])
	y, _ := base64.RawURLEncoding.DecodeString(jwk["y"])
	pub := ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(x), Y: new(big.Int).SetBytes(y)}
	h := sha256.Sum256([]byte(GuestProofMessage(method, "/"+route, at)))
	return ecdsa.Verify(&pub, h[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
}

func (r *guestRig) get(t *testing.T, method, route, body string) (int, string) {
	t.Helper()
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	req, _ := http.NewRequest(method, r.g.Base()+"/"+route, reader)
	res, err := (&http.Client{Transport: r.g}).Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, route, err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(b)
}

func TestGuestRelaySignsEachCallWithThePass(t *testing.T) {
	r := newGuestRig(t)
	for _, route := range []string{"api/workspace", "api/terminal/t1/stream?limit=20", "api/workspace"} {
		if status, body := r.get(t, "GET", route, ""); status != 200 || !strings.Contains(body, route) {
			t.Fatalf("%s: %d %s", route, status, body)
		}
	}
	status, body := r.get(t, "POST", "api/room/messages", `{"text":"@agent hi"}`)
	if status != 200 || !strings.Contains(body, `@agent hi`) {
		t.Fatalf("post: %d %s", status, body)
	}
	if r.minted != 1 {
		t.Fatalf("a pass per call: minted %d", r.minted)
	}
	for _, one := range r.asked {
		if !strings.HasSuffix(one, "Bearer pass-1") {
			t.Fatalf("not the pass as the bearer: %q", one)
		}
	}
}

func TestGuestRelayNewPassOnceOnA401(t *testing.T) {
	r := newGuestRig(t)
	r.refuse = 1
	if status, _ := r.get(t, "GET", "api/workspace", ""); status != 200 || r.minted != 2 {
		t.Fatalf("one new pass and one more try: %d, minted %d", status, r.minted)
	}
	r.refuse = 2
	if status, _ := r.get(t, "GET", "api/workspace", ""); status != 401 || r.minted != 3 {
		t.Fatalf("a second 401 is the answer: %d, minted %d", status, r.minted)
	}
}

func TestGuestRelayAPassIsRenewedAtEightMinutes(t *testing.T) {
	r := newGuestRig(t)
	now := time.Now()
	r.g.Now = func() time.Time { return now }
	r.get(t, "GET", "api/workspace", "")
	now = now.Add(GuestPassRefresh + time.Second)
	r.get(t, "GET", "api/workspace", "")
	if r.minted != 2 {
		t.Fatalf("minted %d", r.minted)
	}
}

func TestGuestRelayOnlyItsOwnSandboxAndASession(t *testing.T) {
	r := newGuestRig(t)
	req, _ := http.NewRequest("GET", r.g.Relay.Base("11111111-2222-4333-8444-555555555555")+"/api/workspace", nil)
	if _, err := r.g.RoundTrip(req); err == nil {
		t.Fatal("carried a call to another sandbox")
	}
	r.session = ""
	req, _ = http.NewRequest("GET", r.g.Base()+"/api/workspace", nil)
	if _, err := r.g.RoundTrip(req); err != ErrNoGuestPass {
		t.Fatalf("signed out: %v", err)
	}
}
