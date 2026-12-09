//go:build !js

package console

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/seal2"
)

// THE PHONE'S NETWORK, LENT TO THE MAC AT SIGN-IN (cloud-window; owner 12-10). So the
// Mac's sign-in session is born on the SAME public IP the phone will later use,
// the IP mismatch between the two machines goes away, and the site sees one
// real network — not a forged one; the bytes really leave over this phone.
//
// The Mac opens a cookrew-seal/2 stream of kind "net" on the line the phone
// already holds to it (relay.go · sealed). The phone is the forward proxy on
// that stream: it reads the proxy conversation the Mac's Chrome speaks
// (CONNECT for https, absolute-form GET/POST for http), dials the site over
// THIS phone's own network, and splices. Nothing else is served:
//
//   - the stream is on the phone's sealed line to its OWN Mac (code-paired),
//     so it is this account's Mac and no other: the seal is the account scope;
//   - off by default (SetEnabled): the phone lends its network only while the
//     owner turned the per-card toggle on in the sign-in hand-off;
//   - only CONNECT / GET / POST, only to http (:80) or https (:443);
//   - never to a private, loopback or link-local address (the phone's LAN is
//     the phone's, not the Mac's);
//   - a cap on streams at once, a byte-rate cap so phone data is not drained,
//     and a sliding idle deadline that tears an idle tunnel down.
//
// The Mac end is a dumb loopback forwarder (one Chrome connection -> one "net"
// stream, bytes carried verbatim); all the policy lives here on the phone.

const kindNet = "net"

// NetProxyLimits are the guards; zero means the default beside each.
type NetProxyLimits struct {
	MaxStreams int           // streams at once; 32
	BytesPerSec int          // rate cap across all streams; 6 MiB/s
	Burst       int          // token bucket depth; 2 MiB
	Idle        time.Duration // no bytes over the dialled side for this long -> torn down; 90 s
}

func (l NetProxyLimits) withDefaults() NetProxyLimits {
	if l.MaxStreams <= 0 {
		l.MaxStreams = 32
	}
	if l.BytesPerSec <= 0 {
		l.BytesPerSec = 6 << 20
	}
	if l.Burst <= 0 {
		l.Burst = 2 << 20
	}
	if l.Idle <= 0 {
		l.Idle = 90 * time.Second
	}
	return l
}

// NetProxy serves sealed "net" streams the Mac opens. Make one with NewNetProxy
// and hand its OnStream to the phone's link (relay.go). It is off until the
// owner turns it on for a sign-in.
type NetProxy struct {
	limits NetProxyLimits
	bucket *bucket
	log    func(string)

	mu      sync.Mutex
	enabled bool
	active  int

	// dialOut dials the site over the phone's network; the real one resolves,
	// refuses non-public addresses and meters. Tests replace it.
	dialOut func(ctx context.Context, host string, port int) (net.Conn, error)
	// allowLoopback lets tests reach a local server; never set in the app.
	allowLoopback bool
}

// NewNetProxy makes a proxy, off, with the limits (zero fields take defaults).
func NewNetProxy(limits NetProxyLimits, log func(string)) *NetProxy {
	if log == nil {
		log = func(string) {}
	}
	l := limits.withDefaults()
	p := &NetProxy{limits: l, bucket: newBucket(float64(l.BytesPerSec), float64(l.Burst)), log: log}
	p.dialOut = p.dialReal
	return p
}

// SetEnabled turns the phone's network sharing on or off. Off, every "net"
// stream the Mac opens is refused.
func (p *NetProxy) SetEnabled(on bool) {
	p.mu.Lock()
	p.enabled = on
	p.mu.Unlock()
}

// Enabled is whether the phone is lending its network.
func (p *NetProxy) Enabled() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.enabled
}

// onStream is what the phone's seal link hands every stream the Mac opens.
func (p *NetProxy) onStream(s *seal2.Stream) {
	p.handle(sealNetLine{s})
}

// netLine is a "net" stream as a duplex, so the proxy core is tested without
// the seal cipher (net_tunnel_test.go drives a fake line).
type netLine interface {
	io.Reader
	io.Writer
	kind() string
	respond(status int) error
	closeWrite() error
	abort(code int, reason string)
}

type sealNetLine struct{ s *seal2.Stream }

func (l sealNetLine) Read(p []byte) (int, error)  { return l.s.Read(p) }
func (l sealNetLine) Write(p []byte) (int, error) { return l.s.Write(p) }
func (l sealNetLine) kind() string                { return l.s.Kind }
func (l sealNetLine) respond(status int) error    { return l.s.Respond(status, nil) }
func (l sealNetLine) closeWrite() error           { return l.s.CloseWrite() }
func (l sealNetLine) abort(code int, reason string) {
	l.s.Abort(code, reason)
}

func (p *NetProxy) handle(line netLine) {
	if line.kind() != kindNet {
		line.abort(seal2.AbortUnknownKind, "no such kind here")
		return
	}
	if !p.Enabled() {
		line.abort(seal2.AbortRefused, "the phone is not lending its network")
		return
	}
	if !p.acquire() {
		line.abort(seal2.AbortBusy, "too many connections through the phone")
		return
	}
	defer p.release()
	if err := line.respond(200); err != nil {
		return
	}
	p.proxy(line)
}

func (p *NetProxy) acquire() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.active >= p.limits.MaxStreams {
		return false
	}
	p.active++
	return true
}

func (p *NetProxy) release() {
	p.mu.Lock()
	if p.active > 0 {
		p.active--
	}
	p.mu.Unlock()
}

// proxy reads the one proxy request the Mac's Chrome speaks on this stream and
// serves it. The read side is the buffered reader (it may already hold bytes
// past the request line); the write side is the line itself.
func (p *NetProxy) proxy(line netLine) {
	br := bufio.NewReader(line)
	req, err := http.ReadRequest(br)
	if err != nil {
		line.abort(seal2.AbortProtocol, "not an http proxy request")
		return
	}
	switch req.Method {
	case http.MethodConnect:
		p.doConnect(line, br, req)
	case http.MethodGet, http.MethodPost:
		p.doForward(line, br, req)
	default:
		writeStatus(line, http.StatusMethodNotAllowed, "only CONNECT, GET and POST")
	}
}

// doConnect tunnels a CONNECT (https) to the site over the phone's network.
func (p *NetProxy) doConnect(line netLine, client io.Reader, req *http.Request) {
	host, port, ok := hostPort(req.Host, 0)
	if !ok || (port != 443 && port != 80) {
		writeStatus(line, http.StatusForbidden, "CONNECT only to :443 or :80")
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	remote, err := p.dialOut(ctx, host, port)
	cancel()
	if err != nil {
		writeStatus(line, http.StatusBadGateway, "the phone could not reach "+host)
		p.log("net: dial " + host + " failed: " + err.Error())
		return
	}
	defer remote.Close()
	if _, err := io.WriteString(line, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	splice(line, client, remote)
}

// doForward relays absolute-form http GET/POST over the phone's network,
// keep-alive on the same stream until the client or the far end is done.
func (p *NetProxy) doForward(line netLine, client *bufio.Reader, first *http.Request) {
	tr := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, ok := hostPort(addr, 80)
			if !ok {
				return nil, errors.New("bad address")
			}
			return p.dialOut(ctx, host, port)
		},
		MaxIdleConns:          8,
		IdleConnTimeout:       p.limits.Idle,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
	}
	defer tr.CloseIdleConnections()
	req := first
	for req != nil {
		if req.URL == nil || !strings.EqualFold(req.URL.Scheme, "http") || req.Host == "" {
			writeStatus(line, http.StatusForbidden, "GET/POST only to absolute http:// addresses")
			return
		}
		if req.Method != http.MethodGet && req.Method != http.MethodPost {
			writeStatus(line, http.StatusMethodNotAllowed, "only CONNECT, GET and POST")
			return
		}
		req.RequestURI = ""
		req.URL.Scheme = "http"
		if req.URL.Host == "" {
			req.URL.Host = req.Host
		}
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		resp, err := tr.RoundTrip(req.WithContext(ctx))
		if err != nil {
			cancel()
			writeStatus(line, http.StatusBadGateway, "the phone could not reach "+req.Host)
			return
		}
		keep := !req.Close && !resp.Close && resp.ProtoAtLeast(1, 1)
		writeErr := resp.Write(line)
		resp.Body.Close()
		cancel()
		if writeErr != nil || !keep {
			return
		}
		next, err := http.ReadRequest(client)
		if err != nil {
			return
		}
		req = next
	}
}

// splice copies client<->remote both ways and ends both when either side does.
func splice(line netLine, client io.Reader, remote net.Conn) {
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(remote, client)
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(line, remote)
		done <- struct{}{}
	}()
	<-done
	_ = remote.Close()
	_ = line.closeWrite()
	<-done
}

func writeStatus(w io.Writer, code int, why string) {
	_, _ = fmt.Fprintf(w, "HTTP/1.1 %d %s\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s",
		code, http.StatusText(code), len(why), why)
}

// dialReal resolves the host, refuses any non-public address, dials over the
// phone's own network and meters the connection.
func (p *NetProxy) dialReal(ctx context.Context, host string, port int) (net.Conn, error) {
	ips, err := net.DefaultResolver.LookupIP(ctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return nil, fmt.Errorf("no address for %s", host)
	}
	var pick net.IP
	for _, ip := range ips {
		if p.allowLoopback || isPublicIP(ip) {
			pick = ip
			break
		}
	}
	if pick == nil {
		return nil, fmt.Errorf("%s is not a public address", host)
	}
	d := net.Dialer{Timeout: 20 * time.Second}
	c, err := d.DialContext(ctx, "tcp", net.JoinHostPort(pick.String(), strconv.Itoa(port)))
	if err != nil {
		return nil, err
	}
	return &meteredConn{Conn: c, bucket: p.bucket, idle: p.limits.Idle}, nil
}

// isPublicIP is false for loopback, private, link-local, multicast and
// unspecified addresses: the phone lends its route to the internet, not its LAN.
func isPublicIP(ip net.IP) bool {
	if ip == nil || ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() ||
		ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() {
		return false
	}
	return true
}

// hostPort splits "host:port"; def is the port when there is none (0 means a
// port is required). It refuses an empty host.
func hostPort(hostport string, def int) (host string, port int, ok bool) {
	if hostport == "" {
		return "", 0, false
	}
	h, p, err := net.SplitHostPort(hostport)
	if err != nil {
		if def == 0 {
			return "", 0, false
		}
		h, p = hostport, strconv.Itoa(def)
	}
	n, err := strconv.Atoi(p)
	if err != nil || n <= 0 || n > 65535 || h == "" {
		return "", 0, false
	}
	return h, n, true
}

// meteredConn caps the byte rate (so phone data is not drained) and slides an
// idle deadline on every read and write (an idle tunnel is torn down).
type meteredConn struct {
	net.Conn
	bucket *bucket
	idle   time.Duration
}

func (c *meteredConn) Read(p []byte) (int, error) {
	_ = c.Conn.SetDeadline(time.Now().Add(c.idle))
	n, err := c.Conn.Read(p)
	if n > 0 {
		c.bucket.wait(n)
	}
	return n, err
}

func (c *meteredConn) Write(p []byte) (int, error) {
	_ = c.Conn.SetDeadline(time.Now().Add(c.idle))
	if len(p) > 0 {
		c.bucket.wait(len(p))
	}
	return c.Conn.Write(p)
}

// bucket is a token bucket in bytes: wait(n) blocks just long enough to keep
// the long-run rate at perSec, allowing bursts up to its depth.
type bucket struct {
	mu     sync.Mutex
	perSec float64
	depth  float64
	tokens float64
	last   time.Time
}

func newBucket(perSec, depth float64) *bucket {
	return &bucket{perSec: perSec, depth: depth, tokens: depth, last: time.Now()}
}

func (b *bucket) wait(n int) {
	b.mu.Lock()
	now := time.Now()
	b.tokens += b.perSec * now.Sub(b.last).Seconds()
	if b.tokens > b.depth {
		b.tokens = b.depth
	}
	b.last = now
	b.tokens -= float64(n)
	var sleep time.Duration
	if b.tokens < 0 {
		sleep = time.Duration(-b.tokens / b.perSec * float64(time.Second))
	}
	b.mu.Unlock()
	if sleep > 0 {
		time.Sleep(sleep)
	}
}
