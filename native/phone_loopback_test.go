//go:build !js

package main

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The phone answers only the card's own requests: its secret cookie, set before the page
// loaded and never sent on, and no other; each request goes to the Mac's same port.
func TestLoopbackServesOnlyItsCard(t *testing.T) {
	var got []source.LoopRequest
	mac := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, toLoopRequest(r, nil))
		w.Header().Set("content-type", "text/plain")
		_, _ = w.Write([]byte("hello from the Mac's " + r.URL.String()))
	}))
	defer mac.Close()
	var askedPort int
	lb := newLoopbacks(func(_ context.Context, port int, req source.LoopRequest) (source.LoopAnswer, error) {
		askedPort = port
		// The Mac's own server, as the console would reach it over the line to the Mac.
		body, err := http.Get(mac.URL + req.Path)
		if err != nil {
			return source.LoopAnswer{}, err
		}
		defer body.Body.Close()
		b := new(strings.Builder)
		_, _ = io.Copy(b, body.Body)
		return source.LoopAnswer{Status: body.StatusCode, Headers: [][2]string{{"content-type", "text/plain"}}, Body: base64.StdEncoding.EncodeToString([]byte(b.String()))}, nil
	}, nil)
	defer lb.stop()
	port, err := lb.serve(5417)
	if err != nil {
		t.Fatal(err)
	}
	url := fmt.Sprintf("http://127.0.0.1:%d/a/b?x=1", port)
	res, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("without the card's secret: %d", res.StatusCode)
	}
	res.Body.Close()
	req, _ := http.NewRequest("GET", url, nil)
	req.AddCookie(&http.Cookie{Name: loopCookie, Value: lb.currentSecret()})
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || !strings.Contains(string(b), "/a/b?x=1") {
		t.Fatalf("with the secret: %d %s", res.StatusCode, b)
	}
	if lb.macPort(port) != 5417 {
		t.Fatalf("the phone's port %d serves the Mac's %d", port, lb.macPort(port))
	}
	if askedPort != 5417 {
		t.Fatalf("asked the Mac's port %d", askedPort)
	}
	if len(got) != 1 || got[0].Path != "/a/b?x=1" || withoutCookie([]string{"a=1; " + loopCookie + "=s"}, loopCookie) != "a=1" {
		t.Fatalf("what reached the Mac: %+v", got)
	}
	// Done: the servers stop and the secret changes, so an open page reaches nothing.
	lb.stop()
	if res, err := http.DefaultClient.Do(req); err == nil {
		if res.StatusCode == 200 {
			t.Fatal("still serving after stop")
		}
		res.Body.Close()
	}
}
