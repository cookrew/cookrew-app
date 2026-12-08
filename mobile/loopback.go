package main

// THE MAC'S LOOPBACK, SERVED ON THE PHONE (owner 12-08). A card at
// http://127.0.0.1:<port> is a page on the card's Mac; the phone has nothing
// there. So the app listens on the PHONE's 127.0.0.1:<port> and hands every
// request to the console, which sends it over the line it already has to that
// Mac (direct at home, the sealed relay away) to POST /api/loopback/<port>
// (src/main/loopback-forward.ts). The page keeps its origin, its paths and its
// cookies. Android may reach the phone's loopback over plain http only because
// mygo.json lists it (android.cleartextHosts, a MyGo fork until upstream).
//
// Any app on the phone can reach its loopback, so a request is answered only
// when it carries the card's secret cookie, which only the card's web view
// holds (set before the page loads, HttpOnly) and which never goes to the Mac.
// The servers stop when the card's page closes. HTTP only: no websockets yet.

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

const (
	loopCookie  = "cookrew_loopback"
	loopBodyMax = 20 << 20
)

type loopRequest struct {
	Method  string      `json:"method"`
	Path    string      `json:"path"`
	Headers [][2]string `json:"headers"`
	Body    string      `json:"body,omitempty"`
}

type loopAnswer struct {
	Status  int         `json:"status"`
	Headers [][2]string `json:"headers"`
	Body    string      `json:"body"`
}

// loopbacks are the phone's servers of its Mac's loopback ports.
type loopbacks struct {
	mu      sync.Mutex
	secret  string
	servers map[int]*loopServer // the Mac's port → its server on the phone
	// ask sends one request to the Mac's port (through the console).
	ask func(ctx context.Context, port int, req loopRequest) (loopAnswer, error)
}

type loopServer struct {
	phonePort int
	srv       *http.Server
}

func newLoopbacks(ask func(context.Context, int, loopRequest) (loopAnswer, error)) *loopbacks {
	return &loopbacks{servers: map[int]*loopServer{}, ask: ask, secret: randomSecret()}
}

func randomSecret() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

// isLoopback says whether a page address is a Mac's loopback page.
func isLoopback(host string) bool {
	return host == "127.0.0.1" || host == "localhost" || host == "[::1]" || host == "::1"
}

// serve makes the phone serve the Mac's port, on the same port when it is free
// (the page keeps its origin), else on another; it answers the phone's port.
func (l *loopbacks) serve(port int) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if s, ok := l.servers[port]; ok {
		return s.phonePort, nil
	}
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		if ln, err = net.Listen("tcp", "127.0.0.1:0"); err != nil {
			return 0, err
		}
	}
	srv := &http.Server{Handler: l.handler(port), ReadHeaderTimeout: 10 * time.Second}
	s := &loopServer{phonePort: ln.Addr().(*net.TCPAddr).Port, srv: srv}
	l.servers[port] = s
	go func() { _ = srv.Serve(ln) }()
	return s.phonePort, nil
}

// stop ends every server, and makes a new secret: a page left open after Done reaches nothing.
func (l *loopbacks) stop() {
	l.mu.Lock()
	servers := l.servers
	l.servers = map[int]*loopServer{}
	l.secret = randomSecret()
	l.mu.Unlock()
	for _, s := range servers {
		_ = s.srv.Close()
	}
}

func (l *loopbacks) currentSecret() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.secret
}

func (l *loopbacks) handler(port int) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if c, err := r.Cookie(loopCookie); err != nil || c.Value != l.currentSecret() {
			http.Error(w, "Cookrew: this page opens in Cookrew's card only.", http.StatusForbidden)
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, loopBodyMax+1))
		if err != nil || len(body) > loopBodyMax {
			http.Error(w, "Cookrew: request too large.", http.StatusRequestEntityTooLarge)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
		defer cancel()
		answer, err := l.ask(ctx, port, toLoopRequest(r, body))
		if err != nil {
			http.Error(w, "Cookrew could not reach this page on its Mac: "+err.Error(), http.StatusBadGateway)
			return
		}
		writeLoopAnswer(w, answer)
	})
}

// toLoopRequest is r for the Mac: its path and query, its headers less the card's secret.
func toLoopRequest(r *http.Request, body []byte) loopRequest {
	req := loopRequest{Method: r.Method, Path: r.URL.RequestURI()}
	for name, values := range r.Header {
		if strings.EqualFold(name, "Cookie") {
			if kept := withoutCookie(values, loopCookie); kept != "" {
				req.Headers = append(req.Headers, [2]string{name, kept})
			}
			continue
		}
		for _, v := range values {
			req.Headers = append(req.Headers, [2]string{name, v})
		}
	}
	if len(body) > 0 {
		req.Body = base64.StdEncoding.EncodeToString(body)
	}
	return req
}

// withoutCookie is the Cookie header values joined, less one cookie.
func withoutCookie(values []string, drop string) string {
	var kept []string
	for _, v := range values {
		for _, part := range strings.Split(v, ";") {
			part = strings.TrimSpace(part)
			if part == "" || strings.HasPrefix(part, drop+"=") {
				continue
			}
			kept = append(kept, part)
		}
	}
	return strings.Join(kept, "; ")
}

func writeLoopAnswer(w http.ResponseWriter, a loopAnswer) {
	body, err := base64.StdEncoding.DecodeString(a.Body)
	if err != nil {
		http.Error(w, "Cookrew: the Mac's answer could not be read.", http.StatusBadGateway)
		return
	}
	for _, h := range a.Headers {
		switch strings.ToLower(h[0]) {
		case "content-length", "transfer-encoding", "connection", "keep-alive":
			continue
		}
		w.Header().Add(h[0], h[1])
	}
	status := a.Status
	if status < 100 || status > 999 {
		status = http.StatusBadGateway
	}
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// askConsole is ask through the console page: its sealed line to the Mac (native-page.ts · loopback).
func askConsole(page func() *mygo.Page) func(context.Context, int, loopRequest) (loopAnswer, error) {
	return func(ctx context.Context, port int, req loopRequest) (loopAnswer, error) {
		arg, err := json.Marshal(req)
		if err != nil {
			return loopAnswer{}, err
		}
		type result struct {
			a   loopAnswer
			err error
		}
		done := make(chan result, 1)
		go func() {
			p := page()
			if p == nil {
				done <- result{err: errors.New("the console is not open")}
				return
			}
			a, err := mygo.EvalAs[loopAnswer](p, fmt.Sprintf("return await globalThis.__cookrewLoopback(%d, %s)", port, arg))
			done <- result{a, err}
		}()
		select {
		case r := <-done:
			return r.a, r.err
		case <-ctx.Done():
			return loopAnswer{}, ctx.Err()
		}
	}
}
