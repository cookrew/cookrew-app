//go:build !js

package main

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// THE LOOPBACK, LIVE (owner 12-18, L281): the Mac's live route hands the page's
// answer as it comes, and the phone writes each piece to the page at once, so the
// coboard's never-ending /stream is live on the phone. A Mac without the route is
// asked the whole way, and its word that it could not reach the page is the page's.

// macWith is a Mac's phone API that answers the live route with live, the whole route with whole.
func macWith(t *testing.T, live, whole http.HandlerFunc) (*source.Remote, *atomic.Int32) {
	t.Helper()
	var lives atomic.Int32
	mac := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/live"):
			lives.Add(1)
			live(w, r)
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/api/loopback/"):
			whole(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(mac.Close)
	c := api.NewConsole(nil)
	c.Enter(api.Scope{Base: mac.URL})
	return &source.Remote{API: c}, &lives
}

func sseFrame(w http.ResponseWriter, event string, data string) {
	if event != "" {
		fmt.Fprintf(w, "event: %s\n", event)
	}
	fmt.Fprintf(w, "data: %s\n\n", data)
	w.(http.Flusher).Flush()
}

func cardGet(t *testing.T, lb *loopbacks, macPort int, path string) *http.Response {
	t.Helper()
	port, err := lb.serve(macPort)
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest("GET", fmt.Sprintf("http://127.0.0.1:%d%s", port, path), nil)
	req.AddCookie(&http.Cookie{Name: loopCookie, Value: lb.currentSecret()})
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestLoopbackLiveCarriesAStreamAsItComes(t *testing.T) {
	second := make(chan struct{})
	remote, _ := macWith(t, func(w http.ResponseWriter, r *http.Request) {
		var asked source.LoopRequest
		_ = json.NewDecoder(r.Body).Decode(&asked)
		w.Header().Set("Content-Type", "text/event-stream")
		head, _ := json.Marshal(source.LoopHead{Status: 200, Headers: [][2]string{{"content-type", "text/event-stream"}, {"x-path", asked.Path}}})
		sseFrame(w, "head", string(head))
		sseFrame(w, "", base64.StdEncoding.EncodeToString([]byte("data: {\"rows\":1}\n\n")))
		<-second
		sseFrame(w, "", base64.StdEncoding.EncodeToString([]byte("data: {\"rows\":2}\n\n")))
		<-r.Context().Done()
	}, func(w http.ResponseWriter, _ *http.Request) {
		t.Error("a Mac with the live route was asked the whole way")
	})
	lb := newLoopbacks(remote.Loopback, remote.LoopbackLive)
	defer lb.stop()
	defer close(second)

	res := cardGet(t, lb, 5431, "/api/d/room/stream")
	defer res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("content-type") != "text/event-stream" || res.Header.Get("x-path") != "/api/d/room/stream" {
		t.Fatalf("head: %d %v", res.StatusCode, res.Header)
	}
	lines := bufio.NewReader(res.Body)
	read := func() string {
		got := make(chan string, 1)
		go func() { line, _ := lines.ReadString('\n'); got <- line }()
		select {
		case line := <-got:
			return line
		case <-time.After(3 * time.Second):
			t.Fatal("the page waited for a piece the Mac had sent")
			return ""
		}
	}
	if line := read(); line != "data: {\"rows\":1}\n" {
		t.Fatalf("first piece: %q", line)
	}
	read() // its blank line
	second <- struct{}{}
	if line := read(); line != "data: {\"rows\":2}\n" {
		t.Fatalf("second piece: %q", line)
	}
}

func TestLoopbackLiveFallsBackToAWholeAnswerOnAnOlderMac(t *testing.T) {
	var wholes atomic.Int32
	remote, lives := macWith(t, http.NotFound, func(w http.ResponseWriter, _ *http.Request) {
		wholes.Add(1)
		_ = json.NewEncoder(w).Encode(source.LoopAnswer{Status: 200, Headers: [][2]string{{"content-type", "text/plain"}}, Body: base64.StdEncoding.EncodeToString([]byte("whole"))})
	})
	lb := newLoopbacks(remote.Loopback, remote.LoopbackLive)
	defer lb.stop()
	for i := 0; i < 2; i++ {
		res := cardGet(t, lb, 5432, "/")
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != 200 || string(body) != "whole" {
			t.Fatalf("request %d: %d %q", i, res.StatusCode, body)
		}
	}
	if lives.Load() != 1 || wholes.Load() != 2 {
		t.Fatalf("live asked %d times, whole %d: the live route is asked once, then the whole way", lives.Load(), wholes.Load())
	}
}

func TestLoopbackLivePassesTheMacsRefusalOn(t *testing.T) {
	remote, _ := macWith(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		sseFrame(w, "fail", `{"error":"unreachable","status":502}`)
	}, func(w http.ResponseWriter, _ *http.Request) { t.Error("asked the whole way after a refusal") })
	lb := newLoopbacks(remote.Loopback, remote.LoopbackLive)
	defer lb.stop()
	res := cardGet(t, lb, 5433, "/")
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusBadGateway || !strings.Contains(string(body), "unreachable") {
		t.Fatalf("refusal: %d %q", res.StatusCode, body)
	}
}
