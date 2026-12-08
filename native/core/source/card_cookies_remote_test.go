package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A phone's web view of a card takes the site's cookies from the Mac's
// /api/browser/<card>/signin and hands back what the site holds after.
func TestRemoteCardCookiesOverSignin(t *testing.T) {
	var saved []CardCookie
	var paths []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.Method+" "+r.URL.EscapedPath())
		switch r.Method {
		case http.MethodGet:
			if r.URL.Path == "/api/browser/gone/signin" {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"reason":"not_a_card"}`))
				return
			}
			_, _ = w.Write([]byte(`{"url":"https://a.example.com/","cookies":[{"name":"sid","value":"1","domain":".example.com","path":"/","httpOnly":true,"secure":true}]}`))
		case http.MethodPost:
			var body struct {
				Cookies []CardCookie `json:"cookies"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			saved = body.Cookies
			_, _ = w.Write([]byte(`{"saved":1}`))
		}
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	remote := &Remote{API: client}
	var _ CardCookies = remote

	got, err := remote.CardCookies(context.Background(), "card/1")
	if err != nil || len(got) != 1 || got[0].Name != "sid" || !got[0].HTTPOnly || got[0].Domain != ".example.com" {
		t.Fatalf("CardCookies = %+v, %v", got, err)
	}
	if _, err := remote.CardCookies(context.Background(), "gone"); err == nil || err.Error() != "not_a_card" {
		t.Fatalf("a refused card: %v", err)
	}
	if err := remote.SaveCardCookies(context.Background(), "card/1", []CardCookie{{Name: "sid", Value: "2", Domain: ".example.com", Path: "/"}}); err != nil {
		t.Fatal(err)
	}
	if len(saved) != 1 || saved[0].Value != "2" {
		t.Fatalf("saved %+v", saved)
	}
	want := []string{"GET /api/browser/card%2F1/signin", "GET /api/browser/gone/signin", "POST /api/browser/card%2F1/signin"}
	for i, p := range want {
		if i >= len(paths) || paths[i] != p {
			t.Fatalf("paths %v, want %v", paths, want)
		}
	}
}
