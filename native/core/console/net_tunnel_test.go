//go:build !js

package console

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/seal2"
)

// fakeLine is a "net" stream as a plain duplex, so the proxy is driven without
// the seal cipher. The phone reads the client's bytes from `in` and answers on
// `out`; the test holds the other end of each pipe.
type fakeLine struct {
	in     *io.PipeReader
	out    *io.PipeWriter
	k      string
	status int
	code   int
	done   chan struct{}
}

type clientSide struct {
	w *io.PipeWriter // the test writes the client's bytes here
	r *io.PipeReader // the test reads the phone's answer here
}

func newPair(kind string) (*fakeLine, *clientSide) {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	return &fakeLine{in: inR, out: outW, k: kind, done: make(chan struct{})}, &clientSide{w: inW, r: outR}
}

func (l *fakeLine) Read(p []byte) (int, error)  { return l.in.Read(p) }
func (l *fakeLine) Write(p []byte) (int, error) { return l.out.Write(p) }
func (l *fakeLine) kind() string                { return l.k }
func (l *fakeLine) respond(status int) error    { l.status = status; return nil }
func (l *fakeLine) closeWrite() error {
	err := l.out.Close()
	l.finish()
	return err
}
func (l *fakeLine) abort(code int, reason string) {
	l.code = code
	_ = l.in.CloseWithError(io.EOF)
	_ = l.out.CloseWithError(io.EOF)
	l.finish()
}
func (l *fakeLine) finish() {
	select {
	case <-l.done:
	default:
		close(l.done)
	}
}

// startEcho is a TCP server that writes back whatever it reads.
func startEcho(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() { _, _ = io.Copy(c, c); c.Close() }()
		}
	}()
	return ln.Addr().String()
}

func dialTo(addr string) func(context.Context, string, int) (net.Conn, error) {
	return func(ctx context.Context, _ string, _ int) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, "tcp", addr)
	}
}

func TestNetProxyCONNECTCarriesOverThePhone(t *testing.T) {
	echo := startEcho(t)
	p := NewNetProxy(NetProxyLimits{}, nil)
	p.SetEnabled(true)
	p.dialOut = dialTo(echo)

	line, cs := newPair(kindNet)
	go p.handle(line)

	fmt.Fprint(cs.w, "CONNECT site.example:443 HTTP/1.1\r\nHost: site.example:443\r\n\r\n")
	br := bufio.NewReader(cs.r)
	status, err := br.ReadString('\n')
	if err != nil || !strings.Contains(status, "200") {
		t.Fatalf("connect reply %q err %v", status, err)
	}
	// Drain the rest of the CONNECT response head (blank line).
	for {
		l, _ := br.ReadString('\n')
		if l == "\r\n" || l == "" {
			break
		}
	}
	if line.status != 200 {
		t.Fatalf("stream head status = %d, want 200", line.status)
	}
	fmt.Fprint(cs.w, "hello-over-the-phone")
	got := make([]byte, len("hello-over-the-phone"))
	if _, err := io.ReadFull(br, got); err != nil {
		t.Fatalf("read back: %v", err)
	}
	if string(got) != "hello-over-the-phone" {
		t.Fatalf("echo = %q", got)
	}
	cs.w.Close()
	<-line.done
}

func TestNetProxyForwardGET(t *testing.T) {
	site := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "ok %s", r.URL.Path)
	})}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	t.Cleanup(func() { site.Close() })
	go site.Serve(ln)

	p := NewNetProxy(NetProxyLimits{}, nil)
	p.SetEnabled(true)
	p.dialOut = dialTo(ln.Addr().String())

	line, cs := newPair(kindNet)
	go p.handle(line)

	fmt.Fprint(cs.w, "GET http://site.example/hi HTTP/1.1\r\nHost: site.example\r\nConnection: close\r\n\r\n")
	resp, err := http.ReadResponse(bufio.NewReader(cs.r), nil)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 || string(body) != "ok /hi" {
		t.Fatalf("forward got %d %q", resp.StatusCode, body)
	}
}

func TestNetProxyRefusals(t *testing.T) {
	cases := []struct {
		name    string
		kind    string
		enabled bool
		request string
		// want is either an abort code (>0) or an http status the body should name.
		abort  int
		status string
	}{
		{name: "off by default", kind: kindNet, enabled: false, abort: seal2.AbortRefused},
		{name: "unknown kind", kind: "bogus", enabled: true, abort: seal2.AbortUnknownKind},
		{name: "bad port", kind: kindNet, enabled: true, request: "CONNECT site.example:8080 HTTP/1.1\r\nHost: x\r\n\r\n", status: "403"},
		{name: "method", kind: kindNet, enabled: true, request: "DELETE http://site.example/ HTTP/1.1\r\nHost: x\r\n\r\n", status: "405"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			p := NewNetProxy(NetProxyLimits{}, nil)
			if c.enabled {
				p.SetEnabled(true)
			}
			p.dialOut = func(context.Context, string, int) (net.Conn, error) {
				return nil, fmt.Errorf("should not dial")
			}
			line, cs := newPair(c.kind)
			go p.handle(line)
			if c.request != "" {
				go fmt.Fprint(cs.w, c.request)
			}
			if c.abort > 0 {
				select {
				case <-line.done:
				case <-time.After(2 * time.Second):
					t.Fatal("no abort")
				}
				if line.code != c.abort {
					t.Fatalf("abort code = %d, want %d", line.code, c.abort)
				}
				return
			}
			br := bufio.NewReader(cs.r)
			head, _ := br.ReadString('\n')
			if !strings.Contains(head, c.status) {
				t.Fatalf("reply %q, want %s", head, c.status)
			}
		})
	}
}

func TestNetProxyStreamCap(t *testing.T) {
	block := make(chan struct{})
	p := NewNetProxy(NetProxyLimits{MaxStreams: 1}, nil)
	p.SetEnabled(true)
	p.dialOut = func(ctx context.Context, _ string, _ int) (net.Conn, error) {
		c, s := net.Pipe()
		go func() { <-block; s.Close() }()
		return c, nil
	}

	first, firstClient := newPair(kindNet)
	go p.handle(first)
	fmt.Fprint(firstClient.w, "CONNECT site.example:443 HTTP/1.1\r\nHost: x\r\n\r\n")
	br := bufio.NewReader(firstClient.r)
	if _, err := br.ReadString('\n'); err != nil { // wait until it is established and holding the slot
		t.Fatalf("first connect: %v", err)
	}

	second, _ := newPair(kindNet)
	go p.handle(second)
	select {
	case <-second.done:
	case <-time.After(2 * time.Second):
		t.Fatal("second stream was not refused")
	}
	if second.code != seal2.AbortBusy {
		t.Fatalf("second abort = %d, want AbortBusy", second.code)
	}
	close(block)
	firstClient.w.Close()
}

func TestNetProxyIdleTearsDown(t *testing.T) {
	echo := startEcho(t)
	p := NewNetProxy(NetProxyLimits{Idle: 150 * time.Millisecond}, nil)
	p.SetEnabled(true)
	p.dialOut = func(ctx context.Context, _ string, _ int) (net.Conn, error) {
		var d net.Dialer
		c, err := d.DialContext(ctx, "tcp", echo)
		if err != nil {
			return nil, err
		}
		return &meteredConn{Conn: c, bucket: p.bucket, idle: p.limits.Idle}, nil
	}

	line, cs := newPair(kindNet)
	go p.handle(line)
	fmt.Fprint(cs.w, "CONNECT site.example:443 HTTP/1.1\r\nHost: x\r\n\r\n")
	br := bufio.NewReader(cs.r)
	if _, err := br.ReadString('\n'); err != nil {
		t.Fatalf("connect: %v", err)
	}
	// Send nothing; the idle deadline on the dialled side must tear it down.
	start := time.Now()
	select {
	case <-line.done:
	case <-time.After(2 * time.Second):
		t.Fatal("idle tunnel was not torn down")
	}
	if time.Since(start) > time.Second {
		t.Fatalf("idle teardown took %v", time.Since(start))
	}
}

func TestIsPublicIP(t *testing.T) {
	public := []string{"8.8.8.8", "140.82.112.3", "2606:4700:4700::1111"}
	private := []string{"127.0.0.1", "10.0.0.1", "192.168.1.5", "172.16.0.1", "169.254.1.1", "::1", "0.0.0.0", "224.0.0.1"}
	for _, s := range public {
		if !isPublicIP(net.ParseIP(s)) {
			t.Errorf("%s should be public", s)
		}
	}
	for _, s := range private {
		if isPublicIP(net.ParseIP(s)) {
			t.Errorf("%s should not be public", s)
		}
	}
}

func TestDialRealRefusesNonPublic(t *testing.T) {
	p := NewNetProxy(NetProxyLimits{}, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, err := p.dialReal(ctx, "127.0.0.1", 443); err == nil {
		t.Fatal("a loopback address was dialled")
	}
}

func TestHostPort(t *testing.T) {
	cases := []struct {
		in   string
		def  int
		host string
		port int
		ok   bool
	}{
		{"site.example:443", 0, "site.example", 443, true},
		{"site.example", 80, "site.example", 80, true},
		{"site.example", 0, "", 0, false},
		{"", 80, "", 0, false},
		{"site.example:0", 0, "", 0, false},
		{"site.example:70000", 0, "", 0, false},
	}
	for _, c := range cases {
		h, p, ok := hostPort(c.in, c.def)
		if ok != c.ok || (ok && (h != c.host || p != c.port)) {
			t.Errorf("hostPort(%q,%d) = %q,%d,%v want %q,%d,%v", c.in, c.def, h, p, ok, c.host, c.port, c.ok)
		}
	}
}

func TestBucketLimitsRate(t *testing.T) {
	b := newBucket(100_000, 10_000) // 100 KB/s, 10 KB burst
	b.wait(10_000)                  // spends the burst, no sleep
	start := time.Now()
	b.wait(20_000) // 20 KB past the bucket -> ~0.2 s
	elapsed := time.Since(start)
	if elapsed < 120*time.Millisecond || elapsed > 600*time.Millisecond {
		t.Fatalf("rate wait = %v, want ~0.2s", elapsed)
	}
}
