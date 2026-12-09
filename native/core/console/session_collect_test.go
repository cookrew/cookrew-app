package console

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

// THE NATIVE PHONE APP COLLECTS ITS SIGN-IN (signin-ux 12-08): the request asks to be
// collected, the phone's browser answers it, and the app takes the session with its own
// verifier — 202 while the browser is not done, 201 with the session, anything else over.
func TestCollectWaitsThenTakesTheSession(t *testing.T) {
	now := time.Date(2026, 12, 8, 22, 0, 0, 0, time.UTC)
	answers := []Answer{{Status: 202, Body: json.RawMessage(`{"status":"pending"}`)}, {Status: 201, Body: json.RawMessage(fmt.Sprintf(`{"token":"sess-1","exp":%d,"username":"drej","deviceId":"dev-1","pass":{"grant":"g-1","exp":%d,"deviceId":"dev-1"}}`, now.Add(15*time.Minute).UnixMilli(), now.Add(12*time.Hour).UnixMilli()))}}
	var asked []map[string]string
	reg := func(_ context.Context, method, path string, body any, _ map[string]string) Answer {
		if method != "POST" || path != "/v2/auth/token" {
			t.Fatalf("asked %s %s", method, path)
		}
		asked = append(asked, body.(map[string]string))
		a := answers[0]
		answers = answers[1:]
		return a
	}
	kept, waits := &MemKV{}, &MemKV{}
	s := NewSession(SessionDeps{Registry: reg, Kept: kept, Pending: waits, AppBack: true, Now: func() time.Time { return now },
		AfterFunc: func(time.Duration, func()) func() bool { return func() bool { return true } }})

	if got := s.Collect(context.Background()); !got.None {
		t.Fatalf("nothing pending, yet %+v", got)
	}
	raw, _ := json.Marshal(pending{State: "st", Verifier: "ver", Intent: "sign-in", ReturnTo: "/", At: float64(now.UnixMilli()), Request: "req-1"})
	_ = waits.Set(PendingKey, string(raw))

	if got := s.Collect(context.Background()); !got.Waiting {
		t.Fatalf("the browser is not done: %+v", got)
	}
	if _, ok := waits.Get(PendingKey); !ok {
		t.Fatal("a waiting request was dropped")
	}
	got := s.Collect(context.Background())
	// Signing in is the proof: the pass for this key comes with it, so the gate does not ask again.
	if got.Grant == nil || got.Grant.Grant != "g-1" || got.Grant.DeviceID != "dev-1" {
		t.Fatalf("no pass with the sign-in: %+v", got.Grant)
	}
	if !got.OK || got.ReturnTo != "/" {
		t.Fatalf("collected %+v", got)
	}
	if st := s.Get(); st.Status != StatusIn || st.Username != "drej" {
		t.Fatalf("state %+v", st)
	}
	if _, ok := waits.Get(PendingKey); ok {
		t.Fatal("a spent request was kept")
	}
	if asked[0]["request"] != "req-1" || asked[0]["verifier"] != "ver" {
		t.Fatalf("asked with %v", asked[0])
	}
}

func TestCollectEndsOnARefusal(t *testing.T) {
	now := time.Date(2026, 12, 8, 22, 0, 0, 0, time.UTC)
	reg := func(context.Context, string, string, any, map[string]string) Answer {
		return Answer{Status: 410, Body: json.RawMessage(`{"error":"flow_over","message":"That sign-in is over."}`)}
	}
	waits := &MemKV{}
	s := NewSession(SessionDeps{Registry: reg, Kept: &MemKV{}, Pending: waits, AppBack: true, Now: func() time.Time { return now }})
	raw, _ := json.Marshal(pending{State: "st", Verifier: "ver", Intent: "sign-in", ReturnTo: "/", At: float64(now.UnixMilli()), Request: "req-1"})
	_ = waits.Set(PendingKey, string(raw))
	got := s.Collect(context.Background())
	if got.OK || got.Waiting || got.Message != "That sign-in is over." {
		t.Fatalf("collected %+v", got)
	}
	if _, ok := waits.Get(PendingKey); ok {
		t.Fatal("an ended request was kept")
	}
}

// THE DEVICE PASS IS COLLECTED HOLDING THE SESSION (owner 12-09): a phone app touches the
// passkey in the browser, and the registry mints the pass only for the session that asked.
func TestCollectTakesThePassWithTheSession(t *testing.T) {
	now := time.Date(2026, 12, 9, 1, 0, 0, 0, time.UTC)
	var auth string
	reg := func(_ context.Context, method, path string, body any, headers map[string]string) Answer {
		if path != "/v2/auth/token" {
			t.Fatalf("asked %s %s", method, path)
		}
		auth = headers["authorization"]
		return Answer{Status: 201, Body: json.RawMessage(fmt.Sprintf(`{"grant":"g-9","exp":%d,"deviceId":"dev-9"}`, now.Add(12*time.Hour).UnixMilli()))}
	}
	kept, waits := &MemKV{}, &MemKV{}
	_ = kept.Set(SessionKey, fmt.Sprintf(`{"token":"sess-9","exp":%d,"username":"drej","deviceId":"dev-9"}`, now.Add(10*time.Minute).UnixMilli()))
	s := NewSession(SessionDeps{Registry: reg, Kept: kept, Pending: waits, AppBack: true, Now: func() time.Time { return now },
		AfterFunc: func(time.Duration, func()) func() bool { return func() bool { return true } }})
	s.Boot(context.Background())
	raw, _ := json.Marshal(pending{State: "st", Verifier: "ver", Intent: "grant", ReturnTo: "/", At: float64(now.UnixMilli()), Request: "req-9"})
	_ = waits.Set(PendingKey, string(raw))
	got := s.Collect(context.Background())
	if !got.OK || got.Intent != "grant" || got.Grant == nil || got.Grant.Grant != "g-9" || got.Grant.DeviceID != "dev-9" {
		t.Fatalf("collected %+v (%+v)", got, got.Grant)
	}
	if auth != "Bearer sess-9" {
		t.Fatalf("collected the pass without the session: %q", auth)
	}
	if _, ok := waits.Get(PendingKey); ok {
		t.Fatal("a spent request was kept")
	}
}

// A PAGE THAT FOUND THE PHONE'S KEY IS ANOTHER ACCOUNT'S (owner 12-09, iPhone): the app drops
// its key and says to sign in again, so the next sign-in mints a device of its own.
func TestCollectDropsAKeyAnotherAccountHolds(t *testing.T) {
	now := time.Date(2026, 12, 9, 8, 0, 0, 0, time.UTC)
	reg := func(context.Context, string, string, any, map[string]string) Answer {
		return Answer{Status: 410, Body: json.RawMessage(`{"error":"flow_over","why":"fresh-key"}`)}
	}
	forgot := false
	waits := &MemKV{}
	s := NewSession(SessionDeps{Registry: reg, Kept: &MemKV{}, Pending: waits, AppBack: true, Now: func() time.Time { return now },
		ForgetDevice: func() error { forgot = true; return nil }})
	raw, _ := json.Marshal(pending{State: "st", Verifier: "ver", Intent: "sign-in", ReturnTo: "/", At: float64(now.UnixMilli()), Request: "req-1"})
	_ = waits.Set(PendingKey, string(raw))
	got := s.Collect(context.Background())
	if !forgot {
		t.Fatal("the other account's key was kept")
	}
	if got.OK || got.Waiting || got.Message != copyFreshKey {
		t.Fatalf("collected %+v", got)
	}
}
