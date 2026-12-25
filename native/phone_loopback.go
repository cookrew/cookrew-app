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
// AND ON A DESKTOP, FOR ANOTHER MACHINE'S COBOARD (owner 12-25: 「要类似于手机上
// 访问…代码尽量复用手机端，特别是协议层」). A machine of the account entered in this
// window is as far from this desktop as a Mac is from a phone: its coboard is a
// page of ITS loopback. The window's web view shows it the phone's way, by this
// very code and the same two routes, over the sealed road this desktop already
// has to that machine (macPages, below; app/native_away.go says which pages).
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
	"net/url"
	"strconv"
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

// loopPort is a loopback page's port when its machine may forward it (a user port); else 0.
func loopPort(u *url.URL) int {
	p, err := strconv.Atoi(u.Port())
	if err != nil || p < 1024 || p > 65535 {
		return 0
	}
	return p
}

// loopbackHost: 127.0.0.1, ::1, localhost and *.localhost, which here are this device.
func loopbackHost(host string) bool {
	h := strings.ToLower(strings.TrimSuffix(host, "."))
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// macPages is one web view's way to the loopback pages of the machine its card is
// on: the line to that machine, and this device's servers of its ports, made when
// the first such page is asked for. The same on a phone and on a desktop; only how
// the view is given its key differs (the phone's one cookie store, a desktop
// view's own session).
type macPages struct {
	mu    sync.Mutex
	mac   source.MacLoopback
	loops *loopbacks
}

// reach takes the line to the card's machine; nil leaves it as it was.
func (m *macPages) reach(mac source.MacLoopback) {
	if mac == nil {
		return
	}
	m.mu.Lock()
	m.mac = mac
	m.mu.Unlock()
}

// reached is whether a line to another machine was given: its loopback is then that machine's, not this device's.
func (m *macPages) reached() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.mac != nil
}

// local is where this device loads raw: itself, or for a page of the machine's
// loopback this device's server of that port, the view given its key (setKey) first.
func (m *macPages) local(raw string, setKey func(at string, key source.CardCookie) error) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || !loopbackHost(u.Hostname()) {
		return raw, err
	}
	if u.Scheme != "http" || loopPort(u) == 0 {
		return "", errors.New("this page opens on its own machine only")
	}
	m.mu.Lock()
	if m.loops == nil && m.mac != nil {
		var live liveAsk
		if l, ok := m.mac.(source.MacLoopbackLive); ok {
			live = l.LoopbackLive
		}
		m.loops = newLoopbacks(m.mac.Loopback, live)
	}
	loops := m.loops
	m.mu.Unlock()
	if loops == nil {
		return "", errors.New("no line to this page's machine")
	}
	served, err := loops.serve(loopPort(u))
	if err != nil {
		return "", err
	}
	u.Host = "127.0.0.1:" + strconv.Itoa(served)
	key := source.CardCookie{Name: loopCookie, Value: loops.currentSecret(), Domain: "127.0.0.1", Path: "/", HTTPOnly: true}
	if err := setKey(u.String(), key); err != nil {
		return "", errors.New("the page's key could not be set")
	}
	return u.String(), nil
}

// remote is the machine's own address of a page this device serves (its loopback):
// the card follows the machine's, never this device's port.
func (m *macPages) remote(raw string) string {
	u, err := url.Parse(raw)
	m.mu.Lock()
	loops := m.loops
	m.mu.Unlock()
	if err != nil || loops == nil || u.Hostname() != "127.0.0.1" {
		return raw
	}
	here, _ := strconv.Atoi(u.Port())
	if mac := loops.macPort(here); mac != 0 {
		u.Host = "127.0.0.1:" + strconv.Itoa(mac)
		return u.String()
	}
	return raw
}

// stop ends this device's servers of the machine's loopback (the view went).
func (m *macPages) stop() {
	m.mu.Lock()
	loops := m.loops
	m.mu.Unlock()
	if loops != nil {
		loops.stop()
	}
}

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
	here := ln.Addr().(*net.TCPAddr).Port
	srv := &http.Server{Handler: l.handler(port, here), ReadHeaderTimeout: 10 * time.Second}
	s := &loopServer{phonePort: here, srv: srv}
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

// handler answers the page's requests at this device's port here with the Mac's port's answers.
func (l *loopbacks) handler(port, here int) http.Handler {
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
		asked := asMacOrigin(toLoopRequest(r, body), here, port)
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

// asMacOrigin is req as the page would have sent it on its own machine. When the
// machine's port was taken on this device the page lives at another port here, and
// its Origin and Referer name that one: a server that takes writes from its own
// origin only (the Note host: note-site/server.mjs) refused every command typed
// into a coboard shown that way. They name the machine's port again.
func asMacOrigin(req source.LoopRequest, here, mac int) source.LoopRequest {
	if here == mac {
		return req
	}
	from, to := "http://127.0.0.1:"+strconv.Itoa(here), "http://127.0.0.1:"+strconv.Itoa(mac)
	for i, h := range req.Headers {
		if !strings.EqualFold(h[0], "Origin") && !strings.EqualFold(h[0], "Referer") {
			continue
		}
		if h[1] == from || strings.HasPrefix(h[1], from+"/") {
			req.Headers[i][1] = to + h[1][len(from):]
		}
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
