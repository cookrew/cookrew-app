package console

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/noteline"
	"github.com/cookrew/cookrew-app/native/core/seal2"
)

// deadWire dials connections that can go silent without closing: what a phone that slept comes back
// to. Nothing written on one arrives, nothing is ever read from it, and nobody is told.
type deadWire struct {
	mu    sync.Mutex
	conns []*deadConn
	dials atomic.Int32
	lost  atomic.Int32 // writes into the void
	// plain: HTTP/2 without TLS under it, so the frames written can be read: the client's pings.
	plain bool
	pings atomic.Int32
}

type deadConn struct {
	net.Conn
	wire   *deadWire
	silent atomic.Bool
	once   sync.Once
	closed chan struct{}
	// Of the frames written (plain): the preface and payload still to pass, and a head half read.
	pass int
	head []byte
}

// seen counts the pings among the HTTP/2 frames written: a frame is 9 bytes of head (its length in
// the first three, its kind in the fourth, 6 a ping; the fifth's low bit says it answers one).
func (c *deadConn) seen(p []byte) {
	for len(p) > 0 {
		if c.pass > 0 {
			n := min(c.pass, len(p))
			c.pass, p = c.pass-n, p[n:]
			continue
		}
		n := min(9-len(c.head), len(p))
		c.head, p = append(c.head, p[:n]...), p[n:]
		if len(c.head) == 9 {
			c.pass = int(c.head[0])<<16 | int(c.head[1])<<8 | int(c.head[2])
			if c.head[3] == 6 && c.head[4]&1 == 0 {
				c.wire.pings.Add(1)
			}
			c.head = c.head[:0]
		}
	}
}

func (w *deadWire) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	var d net.Dialer
	raw, err := d.DialContext(ctx, network, addr)
	if err != nil {
		return nil, err
	}
	w.dials.Add(1)
	c := &deadConn{Conn: raw, wire: w, closed: make(chan struct{}), pass: len("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n")}
	w.mu.Lock()
	w.conns = append(w.conns, c)
	w.mu.Unlock()
	return c, nil
}

// open is how many of the connections dialled are not closed from here.
func (w *deadWire) open() (n int) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, c := range w.conns {
		select {
		case <-c.closed:
		default:
			n++
		}
	}
	return n
}

// silence is every connection open now carrying nothing from here on; one dialled later carries.
func (w *deadWire) silence() {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, c := range w.conns {
		c.silent.Store(true)
	}
}

func (c *deadConn) Read(p []byte) (int, error) {
	for {
		if c.silent.Load() {
			<-c.closed
			return 0, net.ErrClosed
		}
		n, err := c.Conn.Read(p)
		if c.silent.Load() {
			continue // it came after the line died: never delivered
		}
		return n, err
	}
}

func (c *deadConn) Write(p []byte) (int, error) {
	if c.wire.plain {
		c.seen(p)
	}
	if c.silent.Load() {
		select {
		case <-c.closed:
			return 0, net.ErrClosed
		default:
			c.wire.lost.Add(1)
			return len(p), nil // into the void
		}
	}
	return c.Conn.Write(p)
}

func (c *deadConn) Close() error {
	c.once.Do(func() { close(c.closed) })
	return c.Conn.Close()
}

// wiredSession is a sealed session to the stand-in machine through the stand-in registry, reached as
// the phone app reaches the relay: over HTTP/2, everything on one connection, through a deadWire.
type wiredSession struct {
	t      *testing.T
	mac    string
	wire   *deadWire
	relay  *Relay
	client *api.Client
	link   *seal2.Link
	downs  atomic.Int32 // long answers asked of the relay
	notes  chan struct{}
	ended  chan string
}

// wired is how a test wants its wire and its lines; the zero value is the app's: TLS, the real times.
type wired struct {
	plain               bool
	pingAfter, pingWait time.Duration
}

func wireSession(t *testing.T, how ...wired) *wiredSession {
	var o wired
	if len(how) > 0 {
		o = how[0]
	}
	code := bytes.Repeat([]byte{7}, 32)
	mac := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "the-pass", "fleet": map[string]any{"ok": true}, "gauges": map[string]any{}})
	reg := consoletest.NewRegistry(t)
	reg.SignInPass = true
	reg.Macs[macID] = mac
	reg.Desktops = []map[string]any{{"id": macID, "name": "Studio", "online": true, "appVersion": "0.8.0", "profile": map[string]any{"os": "darwin"}}}
	kept, pending, keys := &MemKV{}, &MemKV{}, &MemDevices{}
	p := openPage(t, reg, kept, pending, keys, DevicesRoute)
	waitFor(t, "sign-in", func() bool { return viewOf(p).Kind == "sign-in" })
	p.c.Runtime.SignIn(context.Background())
	p = openPage(t, reg, kept, pending, keys, backFrom(reg, p.lastNavigation()))
	_ = kept.Set(CodeKey(macID), base64.RawURLEncoding.EncodeToString(code))
	stop := p.c.Devices.Watch()
	waitFor(t, "the machine's key", func() bool { return p.c.MachineToken(macID) != "" })
	stop()
	token, session := p.c.MachineToken(macID), p.c.Session.Token
	p.c.Relay.Forget() // the page's own session, made on the way in, is not this test's

	s := &wiredSession{t: t, mac: mac, wire: &deadWire{plain: o.plain}, notes: make(chan struct{}, 16), ended: make(chan string, 1)}
	// The relay's front, as its own server is: it hands on at once, and speaks HTTP/2.
	target, _ := url.Parse(reg.URL())
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.FlushInterval = -1
	front := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.Header.Get(RelayRouteHeader), "~seal/down") {
			s.downs.Add(1)
		}
		proxy.ServeHTTP(w, r)
	}))
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy, tr.DialContext = nil, s.wire.dial
	if o.plain {
		only := &http.Protocols{}
		only.SetUnencryptedHTTP2(true)
		front.Config.Protocols, tr.Protocols = only, only
		front.Start()
	} else {
		front.EnableHTTP2 = true
		front.StartTLS()
		pool := x509.NewCertPool()
		pool.AddCert(front.Certificate())
		tr.TLSClientConfig, tr.ForceAttemptHTTP2 = &tls.Config{RootCAs: pool}, true
	}
	t.Cleanup(func() { front.CloseClientConnections(); front.Close() })

	// A relay of this test's own, on the page's session and the machine's code: the app's, but for its lines.
	s.relay = &Relay{APIOrigin: front.URL, Session: session, Kept: kept, Client: &http.Client{Transport: &Lines{Base: tr, PingAfter: o.pingAfter, PingWait: o.pingWait}}, RetryEvery: 100 * time.Millisecond}
	t.Cleanup(s.relay.Forget)
	s.client = api.NewConsole(func() string { return token })
	s.client.HTTP.Transport = s.relay
	s.client.Enter(api.Scope{Base: s.relay.Base(macID)})
	if err := s.ask(15 * time.Second); err != nil {
		t.Fatalf("the first request: %v", err)
	}
	if s.link, _ = s.relay.sealed(context.Background(), macID); s.link == nil {
		t.Fatal("the machine is not reached sealed")
	}
	req, _ := http.NewRequest("GET", front.URL+"/which", nil)
	res, err := s.relay.Client.Transport.RoundTrip(req)
	if err != nil || res.ProtoMajor != 2 || s.wire.dials.Load() != 1 {
		t.Fatalf("the relay is not reached over one HTTP/2 connection: %v, %d dials", err, s.wire.dials.Load())
	}
	res.Body.Close()

	// One stream of the session, open from here to the test's end.
	ctx, cancel := context.WithCancel(Quiet(context.Background()))
	t.Cleanup(cancel)
	opened := make(chan struct{}, 1)
	go func() {
		err := s.client.Stream(ctx, noteline.Path, func(e api.Event) {
			if e.Name == "note" {
				s.notes <- struct{}{}
			}
		}, func() { opened <- struct{}{} })
		s.ended <- fmt.Sprint(err)
	}()
	select {
	case <-opened:
	case <-time.After(15 * time.Second):
		t.Fatal("the stream did not open")
	}
	s.note("before", 10*time.Second)
	return s
}

func (s *wiredSession) ask(within time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), within)
	defer cancel()
	var out map[string]any
	if err := s.client.Get(ctx, "/api/fleet", &out); err != nil {
		return err
	}
	if out["ok"] != true {
		return fmt.Errorf("answered %v", out)
	}
	return nil
}

// note tells the machine a note and waits for it on the stream that was opened at the start.
func (s *wiredSession) note(words string, within time.Duration) {
	s.t.Helper()
	tellMac(s.t, s.mac, "/__note", map[string]any{"agentId": "a-" + words, "name": "Ada", "words": words})
	select {
	case <-s.notes:
	case why := <-s.ended:
		s.t.Fatalf("the session's stream ended: %s", why)
	case <-time.After(within):
		s.t.Fatalf("the note %q did not reach the session's stream in %v", words, within)
	}
}

// A phone back in front after a sleep: the one connection everything rode carries nothing, and nobody
// closed it. A ping was posted into it before the app was looked at. Renew, and the next request is
// answered at once, on the same session, whose stream goes on. It was never answered: the dead
// connection was kept for as long as anything rode it, and every new request and handshake rode it.
func TestBackOnALineThatWentSilentTheSessionGoesOnAtOnce(t *testing.T) {
	s := wireSession(t)
	s.wire.silence()
	s.link.Conn.Tick(time.Now().Add(46 * time.Second)) // a quiet session's ping falls due: posted into the void
	time.Sleep(200 * time.Millisecond)

	at := time.Now()
	s.relay.Renew()
	if err := s.ask(8 * time.Second); err != nil {
		t.Fatalf("back in front: %v after %v", err, time.Since(at).Round(100*time.Millisecond))
	}
	if took := time.Since(at); took > 3*time.Second {
		t.Fatalf("the first answer took %v", took)
	}
	if now, _ := s.relay.sealed(context.Background(), macID); now != s.link || s.link.Conn.Closed() {
		t.Fatal("the session did not go on: another one was made")
	}
	s.note("after", 5*time.Second)
}

// A healthy line pays one connection kept and one long answer for a Renew, and nothing else: requests
// on their way before, during and after are all answered, and the session and its stream go on.
func TestAHealthyLinePaysOneLongAnswerForARenew(t *testing.T) {
	s := wireSession(t)
	downs, dials := s.downs.Load(), s.wire.dials.Load()
	var wg sync.WaitGroup
	errs := make(chan error, 40)
	for i := 1; i <= 40; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := s.ask(15 * time.Second); err != nil {
				errs <- fmt.Errorf("request %d: %w", i, err)
			}
		}()
		if i == 15 {
			s.relay.Renew()
		}
		time.Sleep(2 * time.Millisecond)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
	s.note("after", 5*time.Second)
	if now, _ := s.relay.sealed(context.Background(), macID); now != s.link || s.link.Conn.Closed() {
		t.Fatal("the session did not go on")
	}
	if got := s.downs.Load() - downs; got != 1 {
		t.Fatalf("%d long answers were asked for one Renew", got)
	}
	// What is asked at once of a pool with no connection yet may dial more than one (1 to 4 seen):
	// one is kept. With the one that was left, which goes when it has been idle its time, two are open.
	if got := s.wire.dials.Load() - dials; got < 1 {
		t.Fatalf("%d connections were dialled for one Renew", got)
	}
	waitFor(t, "one connection more, and no other", func() bool { return s.wire.open() == 2 })
	req, _ := http.NewRequest("GET", s.relay.APIOrigin+"/which", nil)
	res, err := s.relay.Client.Transport.RoundTrip(req)
	if err != nil || res.ProtoMajor != 2 {
		t.Fatalf("after a Renew the relay is not reached over HTTP/2: %v", err)
	}
	res.Body.Close()
	// And without a Renew nothing moves.
	downs, dials = s.downs.Load(), s.wire.dials.Load()
	if err := s.ask(15 * time.Second); err != nil {
		t.Fatal(err)
	}
	if s.downs.Load() != downs || s.wire.dials.Load() != dials {
		t.Fatalf("a request alone asked %d long answers and dialled %d connections", s.downs.Load()-downs, s.wire.dials.Load()-dials)
	}
}

// The session's own clock closed it on its silence before the app was told it is back, and something
// asked first: the handshake of a new session began on the dead connection. Renew makes it again on a
// new one, and that very request is answered. It waited out the handshake's 20 s and failed, with
// every request for the machine behind it.
func TestAHandshakeBegunOnADeadLineIsMadeAgain(t *testing.T) {
	s := wireSession(t)
	s.wire.silence()
	s.link.Conn.Tick(time.Now().Add(95 * time.Second))
	waitFor(t, "the session to close on its silence", s.link.Conn.Closed)
	time.Sleep(100 * time.Millisecond)
	lost := s.wire.lost.Load()
	asked := make(chan error, 1)
	go func() { asked <- s.ask(8 * time.Second) }()
	waitFor(t, "the handshake to be sent into the dead line", func() bool { return s.wire.lost.Load() > lost })

	at := time.Now()
	s.relay.Renew()
	if err := <-asked; err != nil {
		t.Fatalf("the request that began the handshake: %v after %v", err, time.Since(at).Round(100*time.Millisecond))
	}
	if took := time.Since(at); took > 3*time.Second {
		t.Fatalf("answered %v after the Renew", took)
	}
	if now, _ := s.relay.sealed(context.Background(), macID); now == nil || now == s.link || now.Conn.Closed() {
		t.Fatal("no new session carries the machine")
	}
}

// A request that waits for a handshake another one began ends at its own time: given 2 s it said it
// had failed after the handshake's 20. The handshake is not its own to end: the one that began it
// is answered once the line is.
func TestARequestBehindAHandshakeEndsAtItsOwnTime(t *testing.T) {
	s := wireSession(t)
	s.wire.silence()
	s.link.Conn.Tick(time.Now().Add(95 * time.Second))
	waitFor(t, "the session to close on its silence", s.link.Conn.Closed)
	time.Sleep(100 * time.Millisecond)
	lost := s.wire.lost.Load()
	first := make(chan error, 1)
	go func() { first <- s.ask(30 * time.Second) }()
	waitFor(t, "the handshake to be sent into the dead line", func() bool { return s.wire.lost.Load() > lost })

	at := time.Now()
	if err := s.ask(2 * time.Second); err == nil {
		t.Fatal("a request was answered through a dead line")
	}
	if took := time.Since(at); took > 4*time.Second {
		t.Fatalf("a request given 2 s ended after %v", took.Round(100*time.Millisecond))
	}
	s.relay.Renew()
	if err := <-first; err != nil {
		t.Fatalf("the request that began the handshake: %v", err)
	}
}

// The app in front as its line dies, and nobody to say so: the connection is asked itself. Nothing
// read for a while, it is pinged; no answer, it is left, and the session goes on over a new one with
// its stream. It was never left: it carried streams, so it was never idle.
func TestALineThatDiesWithNobodyToSayIsLeft(t *testing.T) {
	s := wireSession(t, wired{pingAfter: 300 * time.Millisecond, pingWait: 200 * time.Millisecond})
	s.wire.silence()
	at := time.Now()
	if err := s.ask(8 * time.Second); err != nil {
		t.Fatalf("on a line that died: %v after %v", err, time.Since(at).Round(100*time.Millisecond))
	}
	if took := time.Since(at); took > 4*time.Second {
		t.Fatalf("the first answer took %v", took)
	}
	if now, _ := s.relay.sealed(context.Background(), macID); now != s.link || s.link.Conn.Closed() {
		t.Fatal("the session did not go on: another one was made")
	}
	s.note("after", 5*time.Second)
}

// The check is on the copy a Renew makes too. A phone calls Renew at each return, and its line can die
// after that with nobody to say so: the check must not live only until the first return.
func TestALineThatDiesAfterARenewIsLeftToo(t *testing.T) {
	s := wireSession(t, wired{pingAfter: 300 * time.Millisecond, pingWait: 200 * time.Millisecond})
	s.relay.Renew()
	if err := s.ask(8 * time.Second); err != nil {
		t.Fatalf("after a Renew on a healthy line: %v", err)
	}
	s.note("renewed", 5*time.Second)
	s.wire.silence()
	at := time.Now()
	if err := s.ask(8 * time.Second); err != nil {
		t.Fatalf("on a line that died after a Renew: %v after %v", err, time.Since(at).Round(100*time.Millisecond))
	}
	if took := time.Since(at); took > 4*time.Second {
		t.Fatalf("the first answer took %v", took)
	}
	if now, _ := s.relay.sealed(context.Background(), macID); now != s.link || s.link.Conn.Closed() {
		t.Fatal("the session did not go on: another one was made")
	}
	s.note("after", 5*time.Second)
}

// The check is set on a transport of Lines' own, again on each fresh one, and nowhere else: not on Go's
// default transport, not on the one a caller gave to copy.
func TestTheCheckIsOnLinesOwnTransportAlone(t *testing.T) {
	checked := func(what string, rt http.RoundTripper, after, wait time.Duration) *http.Transport {
		t.Helper()
		tr, ok := rt.(*http.Transport)
		if !ok || tr.HTTP2 == nil || tr.HTTP2.SendPingTimeout != after || tr.HTTP2.PingTimeout != wait {
			t.Fatalf("%s: the check is not set to %v and %v on a transport of its own (%T)", what, after, wait, rt)
		}
		return tr
	}
	untouched := func(what string, tr *http.Transport) {
		t.Helper()
		if tr.HTTP2 != nil && (tr.HTTP2.SendPingTimeout != 0 || tr.HTTP2.PingTimeout != 0) {
			t.Fatalf("%s was given the check: %+v", what, tr.HTTP2)
		}
	}
	std := http.DefaultTransport.(*http.Transport)
	l := &Lines{}
	first := checked("the first", l.current(), LinesPingAfter, LinesPingWait)
	l.Renew()
	second := checked("after a Renew", l.current(), LinesPingAfter, LinesPingWait)
	if first == std || second == std || first == second {
		t.Fatal("Lines does not ride transports of its own")
	}
	untouched("Go's default transport", std)

	given := std.Clone()
	short := &Lines{Base: given, PingAfter: 3 * time.Second, PingWait: time.Second}
	if checked("on a given base", short.current(), 3*time.Second, time.Second) == given {
		t.Fatal("the base a caller gave is ridden itself")
	}
	untouched("the base a caller gave", given)
}

// A connection that is heard from is sent no ping; left with nothing to read, it is pinged: the check
// is on. The real ratio is held by the first line alone: a quiet session's connection is read every
// 40 s (measured), and the check waits a quarter longer at least. The timed part leaves a slow
// runner room: something read every 0.5 s against a check at 2 s, for four checks' time.
func TestAConnectionThatIsHeardFromIsNotPinged(t *testing.T) {
	if beat, check := 40*time.Second, LinesPingAfter; check < beat+beat/4 {
		t.Fatalf("the check comes due after %v: too close to a quiet session's %v", check, beat)
	}
	s := wireSession(t, wired{plain: true, pingAfter: 2 * time.Second, pingWait: time.Second})
	for i := range 16 {
		s.note(fmt.Sprint("beat ", i), 5*time.Second)
		if i == 0 {
			s.wire.pings.Store(0) // from here every gap between two things read is the beat's
		}
		time.Sleep(500 * time.Millisecond)
	}
	if got := s.wire.pings.Load(); got != 0 {
		t.Fatalf("%d pings were sent on a connection heard from every 0.5 s, the check at 2 s", got)
	}
	waitFor(t, "a ping once nothing is read", func() bool { return s.wire.pings.Load() > 0 })
	if err := s.ask(5 * time.Second); err != nil {
		t.Fatalf("after a ping that was answered: %v", err)
	}
}

// The device way's twin (a sandbox, reached with this device's own key): a request that waits for
// a handshake another one began ends at its own time.
func TestARequestBehindADeviceHandshakeEndsAtItsOwnTime(t *testing.T) {
	const sandbox = "5c0ffee0-1234-4abc-9def-0123456789ab"
	began, over := make(chan struct{}, 4), make(chan struct{})
	far := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if strings.HasPrefix(req.Header.Get(RelayRouteHeader), "~seal/hello") {
			began <- struct{}{}
			select { // a far end that never answers a hello
			case <-over:
			case <-req.Context().Done():
			}
		}
		http.Error(w, "nothing here", http.StatusServiceUnavailable)
	}))
	t.Cleanup(func() { close(over); far.Close() })
	dev, err := NewKeyDevice("phone", "A phone")
	if err != nil {
		t.Fatal(err)
	}
	relay := &Relay{APIOrigin: far.URL, Session: func() string { return "s" }, Kept: &MemKV{},
		Device: func(context.Context) (Device, error) { return dev, nil }}
	relay.Learn([]AccountMachine{{ID: sandbox, Sandbox: &SandboxMark{}}})
	ask := func(within time.Duration) error {
		ctx, cancel := context.WithTimeout(context.Background(), within)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, "GET", relay.Base(sandbox)+"/api/fleet", nil)
		res, err := relay.RoundTrip(req)
		if err == nil {
			res.Body.Close()
		}
		return err
	}
	go func() { _ = ask(30 * time.Second) }()
	select {
	case <-began:
	case <-time.After(10 * time.Second):
		t.Fatal("no device handshake was begun")
	}
	at := time.Now()
	if err := ask(time.Second); err == nil {
		t.Fatal("a request was answered by a far end that says nothing")
	}
	if took := time.Since(at); took > 3*time.Second {
		t.Fatalf("a request given 1 s ended after %v", took.Round(100*time.Millisecond))
	}
}
