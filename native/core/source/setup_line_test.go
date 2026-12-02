package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

func TestRemoteSetupLine(t *testing.T) {
	const terminal = "setup + one"
	const run = "run&one"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if r.URL.Path != "/api/setup-line" || query.Get("seat") != "workspace one" {
			t.Errorf("unexpected request URL %s", r.URL)
		}
		switch r.Method {
		case http.MethodPost:
			var body struct {
				TerminalID string
				Line       string
				Enter      bool
				Fresh      bool
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.TerminalID != terminal || body.Line != "fixture" || !body.Enter || !body.Fresh {
				t.Errorf("setup start body %+v (%v)", body, err)
			}
			json.NewEncoder(w).Encode(SetupStart{OK: true, RunID: ptrString(run)})
		case http.MethodGet:
			if query.Get("terminal") != terminal || query.Get("run") != run {
				t.Errorf("setup status query %v", query)
			}
			json.NewEncoder(w).Encode(SetupNow{State: "running", LastLine: "waiting"})
		default:
			t.Errorf("unexpected request method %s", r.Method)
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	remote := &Remote{API: client, seat: "workspace one"}
	start, err := remote.SetupLineStart(context.Background(), terminal, "fixture", true, true)
	if err != nil || !start.OK || start.RunID == nil || *start.RunID != run {
		t.Fatalf("setup start %+v (%v)", start, err)
	}
	now, err := remote.SetupLineNow(context.Background(), terminal, run)
	if err != nil || now == nil || now.State != "running" || now.LastLine != "waiting" {
		t.Fatalf("setup status %+v (%v)", now, err)
	}
}

func ptrString(value string) *string { return &value }
