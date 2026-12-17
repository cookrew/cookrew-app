//go:build !js

package main

// THE MAC'S LOOPBACK, SERVED ON THE PHONE (owner 12-08; ported from the
// retired web view shell). A card at http://127.0.0.1:<port> is a page on the
// card's Mac; the phone has nothing there. So the app listens on the PHONE's
// 127.0.0.1:<port> and hands every request over the line it already has to
// that Mac (source.MacLoopback: POST /api/loopback/<port>,
// src/main/loopback-forward.ts). The page keeps its origin, its paths and its
// cookies. iOS reaches the phone's loopback over plain http by
// NSAllowsLocalNetworking, Android by mygo.json's android.cleartextHosts.
//
// Any app on the phone can reach its loopback, so a request is answered only
// when it carries the card's secret cookie, which only the card's web view
// holds (set before the page loads, HttpOnly) and which never goes to the Mac.
// The servers stop when the card's view goes. HTTP only: no websockets yet.
//
// An answer crosses as it comes (owner 12-18, L281): the Mac's live route
// (loopback-live.ts) hands the page's head and then each piece of its body, and
// the phone writes and flushes each one, so a stream that never ends (the
// coboard's /stream) is live here. A Mac that predates it answers whole.

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

const (
	loopCookie  = "cookrew_loopback"
	loopBodyMax = 20 << 20
)

// loopbacks are one card's servers of its Mac's loopback ports.
type loopbacks struct {
	mu      sync.Mutex
	secret  string
	servers map[int]*loopServer // the Mac's port → its server on the phone
	ask     func(ctx context.Context, port int, req source.LoopRequest) (source.LoopAnswer, error)
	// live asks with the answer as it comes; nil, or wholeOnly once the Mac said it has no live route.
	live      liveAsk
	wholeOnly atomic.Bool
}

// liveAsk is source.MacLoopbackLive · LoopbackLive.
type liveAsk func(ctx context.Context, port int, req source.LoopRequest, head func(source.LoopHead), data func([]byte)) error

// loopHeadWait is how long the phone waits for the page's head; after it, a quiet answer is the page's to keep.
const loopHeadWait = 45 * time.Second

type loopServer struct {
	phonePort int
	srv       *http.Server
}

func newLoopbacks(ask func(context.Context, int, source.LoopRequest) (source.LoopAnswer, error), live liveAsk) *loopbacks {
	return &loopbacks{servers: map[int]*loopServer{}, ask: ask, live: live, secret: randomSecret()}
}

func randomSecret() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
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

// macPort is the Mac's port the phone's port serves; 0 when none.
func (l *loopbacks) macPort(phonePort int) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	for mac, s := range l.servers {
		if s.phonePort == phonePort {
			return mac
		}
	}
	return 0
}

// stop ends every server, and makes a new secret: a page left open reaches nothing.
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
		asked := toLoopRequest(r, body)
		if l.live != nil && !l.wholeOnly.Load() && l.serveLive(w, r, port, asked) {
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), loopHeadWait)
		defer cancel()
		answer, err := l.ask(ctx, port, asked)
		if err != nil {
			http.Error(w, "Cookrew could not reach this page on its Mac: "+err.Error(), http.StatusBadGateway)
			return
		}
		writeLoopAnswer(w, answer)
	})
}

// serveLive answers r with the page's answer as it comes; false (nothing written)
// when the Mac has no live route, for the whole-answer way to take it.
func (l *loopbacks) serveLive(w http.ResponseWriter, r *http.Request, port int, asked source.LoopRequest) bool {
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	headed := false
	wait := time.AfterFunc(loopHeadWait, cancel)
	defer wait.Stop()
	flush := func() {
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}
	err := l.live(ctx, port, asked, func(h source.LoopHead) {
		wait.Stop()
		if headed {
			return
		}
		headed = true
		writeLoopHead(w, h.Status, h.Headers)
		flush()
	}, func(b []byte) {
		if headed {
			_, _ = w.Write(b)
			flush()
		}
	})
	if headed {
		return true // the page has its head; a line that drops now ends the answer short, as a network would
	}
	if errors.Is(err, source.ErrLoopWholeOnly) {
		l.wholeOnly.Store(true)
		return false
	}
	var refused *source.LoopRefusal
	switch {
	case errors.As(err, &refused):
		http.Error(w, "Cookrew could not reach this page on its Mac: "+refused.Reason, refused.Status)
	case ctx.Err() != nil && r.Context().Err() == nil:
		http.Error(w, "Cookrew: this page's Mac did not answer in time.", http.StatusGatewayTimeout)
	case err != nil:
		http.Error(w, "Cookrew could not reach this page on its Mac: "+err.Error(), http.StatusBadGateway)
	default:
		http.Error(w, "Cookrew: this page's Mac answered nothing.", http.StatusBadGateway)
	}
	return true
}

// toLoopRequest is r for the Mac: its path and query, its headers less the card's secret.
func toLoopRequest(r *http.Request, body []byte) source.LoopRequest {
	req := source.LoopRequest{Method: r.Method, Path: r.URL.RequestURI(), Headers: [][2]string{}}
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

func writeLoopAnswer(w http.ResponseWriter, a source.LoopAnswer) {
	body, err := base64.StdEncoding.DecodeString(a.Body)
	if err != nil {
		http.Error(w, "Cookrew: the Mac's answer could not be read.", http.StatusBadGateway)
		return
	}
	writeLoopHead(w, a.Status, a.Headers)
	_, _ = w.Write(body)
}

// writeLoopHead writes the page's status and headers, less the ones this server frames itself.
func writeLoopHead(w http.ResponseWriter, status int, headers [][2]string) {
	for _, h := range headers {
		switch strings.ToLower(h[0]) {
		case "content-length", "transfer-encoding", "connection", "keep-alive":
			continue
		}
		w.Header().Add(h[0], h[1])
	}
	if status < 100 || status > 999 {
		status = http.StatusBadGateway
	}
	w.WriteHeader(status)
}
