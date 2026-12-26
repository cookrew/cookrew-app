package console

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

const machine = "0f2c1a9e-5b7d-4c3e-9a1f-6d8e2b4c7a10"

// A request marked CodeSealed leaves inside the session the connect code seals, or not at
// all: with no code held nothing is sent, where an unmarked one goes the ordinary way.
func TestCodeSealedNeverGoesPlain(t *testing.T) {
	var asked atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		_, _ = w.Write([]byte(`{"ok":true,"key":"not the Mac's"}`))
	}))
	defer server.Close()
	relay := &Relay{APIOrigin: server.URL, Session: func() string { return "s" }, Kept: &MemKV{}, Client: server.Client()}
	url := relay.Base(machine) + "/api/use/sources/unlock/begin"

	plain, _ := http.NewRequestWithContext(context.Background(), "POST", url, nil)
	if res, err := relay.send(plain); err != nil || res.StatusCode != 200 || asked.Load() != 1 {
		t.Fatalf("the ordinary way: %v, asked %d", err, asked.Load())
	}

	marked, _ := http.NewRequestWithContext(CodeSealed(context.Background()), "POST", url, nil)
	if _, err := relay.send(marked); !errors.Is(err, ErrNotCodeSealed) {
		t.Fatalf("a marked request with no code: %v", err)
	}
	if asked.Load() != 1 {
		t.Fatalf("a marked request left unsealed: asked %d", asked.Load())
	}
}

// With a code held but no session to be had (the other end does not answer the handshake),
// a machine never sealed before falls back to the ordinary way for unmarked requests only.
func TestCodeSealedDoesNotFallBack(t *testing.T) {
	var plain atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(RelayRouteHeader) == "api/use/sources/unlock/begin" {
			plain.Add(1)
			_, _ = w.Write([]byte(`{"ok":true,"key":"not the Mac's"}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer server.Close()
	kept := &MemKV{}
	_ = kept.Set(CodeKey(machine), "Q29va3Jld0Nvbm5lY3RDb2RlRm9yVGhpc0Jyb3dzZXI")
	relay := &Relay{APIOrigin: server.URL, Session: func() string { return "s" }, Kept: kept, Client: server.Client(), RetryEvery: 20 * time.Millisecond}
	url := relay.Base(machine) + "/api/use/sources/unlock/begin"

	marked, _ := http.NewRequestWithContext(CodeSealed(context.Background()), "POST", url, nil)
	if _, err := relay.send(marked); err == nil {
		t.Fatal("a marked request was answered with no sealed session")
	}
	if plain.Load() != 0 {
		t.Fatalf("a marked request left unsealed: %d", plain.Load())
	}
	// The same request unmarked does fall back: the mark is what held the one above.
	unmarked, _ := http.NewRequestWithContext(context.Background(), "POST", url, nil)
	if res, err := relay.send(unmarked); err != nil || res.StatusCode != 200 || plain.Load() != 1 {
		t.Fatalf("the ordinary way: %v, plain %d", err, plain.Load())
	}
}

// A knock for a direct line carries this device's key for the machine and the device's own
// addresses: it leaves inside the session the connect code seals, or not at all. With the key
// held and no code, an unmarked request would take the ordinary way through the relay.
func TestAKnockNeverGoesPlain(t *testing.T) {
	var asked atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		_, _ = w.Write([]byte(`{"sdp":"not the Mac's"}`))
	}))
	defer server.Close()
	kept := &MemKV{}
	_ = kept.Set(TokenKey(machine), "the-key-this-device-holds")
	relay := &Relay{APIOrigin: server.URL, Session: func() string { return "s" }, Kept: kept, Client: server.Client()}
	if _, _, err := relay.knockThrough(machine)(context.Background(), []byte(`{"sdp":"v=0"}`)); !errors.Is(err, ErrNotCodeSealed) {
		t.Fatalf("a knock with no sealed session: %v", err)
	}
	if asked.Load() != 0 {
		t.Fatalf("a knock left unsealed: asked %d", asked.Load())
	}
}
