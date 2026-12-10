package source

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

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
