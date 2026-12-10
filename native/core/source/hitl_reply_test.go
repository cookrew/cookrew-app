package source

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// Owner 12-11: the Mac's tracker mirror and the stream Chat reads from number
// checkpoints apart, so the machine's echo can carry another index for the SAME
// reply. The uuid is the identity both agree on, and the tap must not be
// refused (the Mac had saved the read; the phone still said "could not").
func TestRemoteReplySeenConfirmsTheNamedIdentity(t *testing.T) {
	reply := TurnRecord{Index: 224, UUID: "the-reply", StartedAt: 42}
	for _, tc := range []struct {
		name, body string
		ok         bool
	}{
		{"the mirror numbered it 222", `{"ok":true,"checkpoint":{"uuid":"the-reply","index":222,"startedAt":42},"seenAt":123}`, true},
		{"another reply", `{"ok":true,"checkpoint":{"uuid":"newer","index":224,"startedAt":42},"seenAt":123}`, false},
		{"no seen time", `{"ok":true,"checkpoint":{"uuid":"the-reply","index":224,"startedAt":42}}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			client := api.NewConsole(nil)
			client.Enter(api.Scope{Base: server.URL})
			remote := &Remote{API: client}
			if err := remote.ReplySeen(t.Context(), "agent", reply); (err == nil) != tc.ok {
				t.Fatalf("ReplySeen returned %v, want success %v", err, tc.ok)
			}
		})
	}
}

// A scraped exchange has no uuid, so it is named by its index and start. The
// machine's copy may have learned a uuid since (an extra, not another reply);
// a different start is a different exchange and is refused.
func TestRemoteReplySeenConfirmsAnUuidlessRead(t *testing.T) {
	reply := TurnRecord{Index: 7, StartedAt: 99}
	for _, tc := range []struct {
		name, body string
		ok         bool
	}{
		{"uuid learned since", `{"ok":true,"checkpoint":{"uuid":"scraped","index":7,"startedAt":99},"seenAt":5}`, true},
		{"same pair, no uuid", `{"ok":true,"checkpoint":{"index":7,"startedAt":99},"seenAt":5}`, true},
		{"another start", `{"ok":true,"checkpoint":{"uuid":"scraped","index":7,"startedAt":100},"seenAt":5}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			client := api.NewConsole(nil)
			client.Enter(api.Scope{Base: server.URL})
			remote := &Remote{API: client}
			if err := remote.ReplySeen(t.Context(), "agent", reply); (err == nil) != tc.ok {
				t.Fatalf("ReplySeen returned %v, want success %v", err, tc.ok)
			}
		})
	}
}

func TestRemoteReplySeenRequiresTheCheckpointReceipt(t *testing.T) {
	reply := TurnRecord{Index: 3, UUID: "the-reply", StartedAt: 42}
	for _, tc := range []struct {
		name, body string
		ok         bool
		old        bool
		status     int
	}{
		{"durable receipt", `{"ok":true,"checkpoint":{"uuid":"the-reply","index":3,"startedAt":42},"seenAt":123}`, true, false, 200},
		{"no receipt", `{"ok":true}`, false, false, 200},
		{"wrong reply", `{"ok":true,"checkpoint":{"uuid":"older-reply","index":2,"startedAt":1},"seenAt":123}`, false, false, 200},
		{"older Mac", `{}`, false, true, 404},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body struct {
					UUID      string  `json:"uuid"`
					Index     int     `json:"index"`
					StartedAt float64 `json:"startedAt"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.UUID != "the-reply" || body.Index != 3 || body.StartedAt != 42 ||
					r.Method != http.MethodPost || r.URL.Path != "/api/terminal/agent/reply-seen" {
					t.Errorf("invalid read request: %s %s, %+v, %v", r.Method, r.URL.Path, body, err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			client := api.NewConsole(nil)
			client.Enter(api.Scope{Base: server.URL})
			remote := &Remote{API: client}
			err := remote.ReplySeen(t.Context(), "agent", reply)
			if (err == nil) != tc.ok || errors.Is(err, ErrReplySeenUnsupported) != tc.old {
				t.Fatalf("ReplySeen returned %v, want success %v, unsupported %v", err, tc.ok, tc.old)
			}
		})
	}
}
