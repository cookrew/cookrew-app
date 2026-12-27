package console

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

func TestSealedOpeningUsesTheSnapshotWritersAndTheAppReader(t *testing.T) {
	const fixture = "A saved paragraph in an invented workspace. "
	large := strings.Repeat(fixture, 500)
	snapshot := map[string]any{
		"rev": 1, "machine": map[string]any{"name": large},
		"workspaces": []map[string]any{{"id": "invented", "loose": []any{}, "agents": []map[string]any{{
			"id": "agent", "phase": "offline", "lastReply": map[string]bool{"seen": true}, "reply": large,
		}}}},
	}
	for _, c := range []struct {
		path    string
		kind    api.OpeningSnapshot
		config  map[string]any
		payload []string
	}{
		{"/api/events", api.OpeningWorkspace, map[string]any{"workspaceOpening": map[string]string{"fixture": large}}, []string{"workspace"}},
		{"/api/fleet/stream?fleet=1&parts=1", api.OpeningFleet, map[string]any{"fleet": map[string]any{"type": "snapshot", "snapshot": snapshot}}, []string{"snapshot", "rest"}},
	} {
		t.Run(c.path, func(t *testing.T) {
			route, _, _ := strings.Cut(c.path, "?")
			relay, down := sealedMac(t, map[string]any{route: c.config})
			client := api.NewConsole(nil)
			client.HTTP = &http.Client{Transport: relay}
			client.Enter(api.Scope{Base: relay.Base(macID)})
			ctx, cancel := context.WithTimeout(CodeSealed(context.Background()), 5*time.Second)
			defer cancel()
			if _, err := client.Bytes(ctx, "/api/pair"); err != nil {
				t.Fatal(err)
			}
			before := down.n.Load()
			var got []string
			client.Events(ctx, api.StreamOptions{Path: c.path, Opening: c.kind, KeepInitialSnapshot: true, OnEvent: func(e api.Event) {
				kind := e.Name
				if kind == "message" {
					var event struct{ Type string }
					if err := json.Unmarshal(e.Data, &event); err != nil {
						t.Fatal(err)
					}
					kind = event.Type
				}
				if !strings.Contains(string(e.Data), large) {
					t.Errorf("fixture missing from %s", kind)
				}
				got = append(got, kind)
				if len(got) == len(c.payload) {
					cancel()
				}
			}})
			if strings.Join(got, ",") != strings.Join(c.payload, ",") {
				t.Fatalf("opening %q, want %q", got, c.payload)
			}
			// A fallback to plain would still decode. Its payload is larger than
			// the largest padded fixture, even with a separate pad on each part.
			if wire := down.n.Load() - before; wire >= int64(len(large)*len(c.payload)) {
				t.Errorf("%d bytes crossed, expected the padded opening", wire)
			}
		})
	}
}
