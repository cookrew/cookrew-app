package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// Away, the Mac's unlock door is its two routes; a refusal comes back in the Mac's own words.
func TestRemoteUnlockDoor(t *testing.T) {
	var got []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		got = append(got, r.Method+" "+r.URL.Path)
		switch r.URL.Path {
		case "/api/use/sources/unlock/begin":
			_, _ = w.Write([]byte(`{"ok":true,"key":"k","challenge":"c","remember":0}`))
		case "/api/use/sources/unlock":
			if body["sealed"] != "box" {
				t.Errorf("sealed %v", body["sealed"])
			}
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"ok":false,"error":"A password only reaches this Mac inside its sealed session."}`))
		}
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	remote := &Remote{API: client}

	begin, err := remote.UnlockBegin(context.Background())
	if err != nil || string(begin) != `{"ok":true,"key":"k","challenge":"c","remember":0}` {
		t.Fatalf("begin %s %v", begin, err)
	}
	refused, err := remote.Unlock(context.Background(), "box")
	var said struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err != nil || json.Unmarshal(refused, &said) != nil || said.OK || said.Error != "A password only reaches this Mac inside its sealed session." {
		t.Fatalf("refused %s %v", refused, err)
	}
	if len(got) != 2 || got[0] != "POST /api/use/sources/unlock/begin" || got[1] != "POST /api/use/sources/unlock" {
		t.Fatalf("calls %v", got)
	}
}

// A remembered password's id goes back to the Mac over its own route.
func TestRemoteUnlockForget(t *testing.T) {
	var path string
	var body map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.Method + " " + r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(`{"ok":true,"forgotten":true}`))
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	said, err := (&Remote{API: client}).UnlockForget(context.Background(), "id-1")
	if err != nil || string(said) != `{"ok":true,"forgotten":true}` {
		t.Fatalf("said %s %v", said, err)
	}
	if path != "POST /api/use/sources/unlock/forget" || body["id"] != "id-1" {
		t.Fatalf("asked %s %v", path, body)
	}
}
