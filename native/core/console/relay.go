package console

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/seal2"
)

// A MACHINE ON THE RELAY (machine-scope.ts, machine-relay.ts, path/seal-plane.ts):
// every call leaves at the relay's ONE address with the machine and the route
// in headers and the account session beside them; a machine this browser holds
// a connect code for is reached through one cookrew-seal/2 session instead,
// which the relay carries without reading. Once that machine has spoken v2 here
// (the pin), a request that cannot go sealed fails: it never goes plain again.

const (
	RelaySessionHeader = "x-cookrew-session"
	RelayMachineHeader = "x-cookrew-machine"
	RelayRouteHeader   = "x-cookrew-route"
	RelayPrefix        = "/api/m"
	RelayUnauth        = "unauthenticated"
	RelayNoLink        = "no_link"
	relayRouteMax      = 4096
	TokenPrefix        = "cr_token:"
	CodePrefix         = "cr_code:"
)

var (
	routeChars   = regexp.MustCompile(`^[\x21-\x22\x24-\x7e]+$`)
	climbing     = regexp.MustCompile(`(?i)%2f|%5c|%2e|\\`)
	codeShape    = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	relayedRoots = map[string]bool{"api": true, "~seal": true}
)

// IsRelayedRoute is machine-relay.ts · isRelayedRoute.
func IsRelayedRoute(route string) bool {
	path, _, _ := strings.Cut(route, "?")
	if climbing.MatchString(path) {
		return false
	}
	segs := strings.Split(path, "/")
	if !relayedRoots[segs[0]] {
		return false
	}
	for _, s := range segs {
		if s == ".." || s == "." {
			return false
		}
	}
	return true
}

// MachineRelayPath is machine-relay.ts · machineRelayPath; "" when it is no relayed path.
func MachineRelayPath(machineID, route string) string {
	id := strings.ToLower(machineID)
	bare := strings.TrimLeft(route, "/")
	if !IsMachineID(id) || !IsRelayedRoute(bare) {
		return ""
	}
	return RelayPrefix + "/" + id + "/" + bare
}

// RelayPathFromHeaders is machine-relay.ts · relayPathFromHeaders.
func RelayPathFromHeaders(machine, route string) string {
	if !IsMachineID(machine) || len(route) == 0 || len(route) > relayRouteMax || !routeChars.MatchString(route) {
		return ""
	}
	return MachineRelayPath(machine, route)
}

// TokenKey and CodeKey are where this browser keeps a machine's key and connect code (pairing-scope.ts).
func TokenKey(machineID string) string { return TokenPrefix + strings.ToLower(machineID) }
func CodeKey(machineID string) string  { return CodePrefix + strings.ToLower(machineID) }
func pinKey(machineID string) string   { return CodeKey(machineID) + ":seal2" }

// SealPinKey is where the relay notes that a machine was reached inside a session its connect
// code sealed. Once it is there the relay sends that machine nothing outside one (sealed).
func SealPinKey(machineID string) string { return pinKey(machineID) }

type codeSealedKey struct{}

// CodeSealed marks a context whose requests may only leave inside the session the machine's
// connect code seals: with no code held, or no such session to be had, they fail and nothing
// is sent. What answers them is then the machine that was paired, and nobody on the way.
func CodeSealed(ctx context.Context) context.Context {
	return context.WithValue(ctx, codeSealedKey{}, true)
}

// ErrNotCodeSealed is what a CodeSealed request gets when it could not go that way.
var ErrNotCodeSealed = errors.New("This Mac could not be reached inside its sealed session. Try again.")

// Relay reaches the account's machines.
type Relay struct {
	APIOrigin string
	// Session is the account session the relay wants beside a machine's own token.
	Session func() string
	// Refused is told when the relay itself refused the session.
	Refused func()
	Kept    KV
	Client  *http.Client
	// RetryEvery shortens the sealed carrier's waits in tests.
	RetryEvery time.Duration
	// Device is this console's own device key: a sandbox of the account is dialled sealed with it
	// (device mode, machine-road.ts), no code held and nothing paired. Nil: never.
	Device func(ctx context.Context) (Device, error)
	// Direct opens a machine's direct line (direct.go). Nil: every session stays on the relay.
	Direct DirectDial
	// DirectEvery shortens the waits between looks for a direct line in tests.
	DirectEvery time.Duration
	// Network names the network this device is on now (rtcplane · LocalNetwork); nil: not known, the waits alone decide.
	Network func() string

	// directLook shortens how often the network is looked at, in tests.
	directLook time.Duration

	rest restState

	mu       sync.Mutex
	directs  map[string]DirectLine
	rtcNodes map[string]bool
	// Why each machine's session stays on the relay, and the steps not told it yet (direct_report.go).
	helds     map[string]string
	steps     stepQueue
	links     map[string]*sealLink
	fails     map[string]int
	sandboxes map[string]bool
}

// SealedRoadKey is the key a sandbox is held with (machine-road.ts · SEALED_ROAD_KEY): never a
// credential, since the sandbox sets this device's own inside the seal; it only says "entered".
const SealedRoadKey = "sealed-road"

// deviceRoad marks a link dialled in device mode, where a code-mode link carries its code.
const deviceRoad = "device"

// Learn takes the account listing as read: which of its machines are sandboxes (machine-road.ts · learn).
func (r *Relay) Learn(rows []AccountMachine) {
	next, nodes := map[string]bool{}, map[string]bool{}
	for _, row := range rows {
		if row.Sandbox != nil {
			next[strings.ToLower(row.ID)] = true
		}
		if row.RTCNode {
			nodes[strings.ToLower(row.ID)] = true
		}
	}
	r.mu.Lock()
	r.sandboxes = next
	r.rtcNodes = nodes
	r.mu.Unlock()
}

// DeviceSealed says whether that machine is reached sealed with this device's own key: a sandbox
// of the account, for which no connect code is held. Nothing to it ever goes in the clear.
func (r *Relay) DeviceSealed(machine string) bool {
	if r.Device == nil {
		return false
	}
	if code, ok := r.Kept.Get(CodeKey(machine)); ok && codeShape.MatchString(code) {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.sandboxes[strings.ToLower(machine)]
}

type sealLink struct {
	code     string
	link     *seal2.Link
	err      error
	done     chan struct{}
	failedAt time.Time
	// again ends the handshake under way, for Renew (rest.go): moved says it was, so it is made anew.
	again context.CancelFunc
	moved bool
}

// shakenBy waits for the handshake another request began, no longer than ctx: the handshake goes on
// for those still waiting, and the one that began it stays with it.
func shakenBy(ctx context.Context, held *sealLink) error {
	select {
	case <-held.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// shaken makes a link's handshake, with 20 s for it, and again at once each time Renew ended it: the
// connections it began on were left, and nothing says they still carry (lines.go).
func (r *Relay) shaken(entry *sealLink, shake func(context.Context) (*seal2.Started, error)) (*seal2.Started, error) {
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		r.mu.Lock()
		entry.again, entry.moved = cancel, false
		r.mu.Unlock()
		started, err := shake(ctx)
		cancel()
		r.mu.Lock()
		moved := entry.moved
		entry.again = nil
		r.mu.Unlock()
		if err == nil || !moved {
			return started, err
		}
	}
}

// sealRetry is how long a failed sealed try waits before the next (seal-plane.ts: 5 s doubling to 5 min).
func sealRetry(fails int) time.Duration {
	wait := 5 * time.Second
	for i := 1; i < fails && wait < 5*time.Minute; i++ {
		wait *= 2
	}
	return min(wait, 5*time.Minute)
}

func (r *Relay) transport() http.RoundTripper {
	if r.Client != nil && r.Client.Transport != nil {
		return r.Client.Transport
	}
	return http.DefaultTransport
}

// Base is a machine's address on the relay.
func (r *Relay) Base(machineID string) string {
	return strings.TrimRight(r.APIOrigin, "/") + RelayPrefix + "/" + strings.ToLower(machineID)
}

// machineOf reads a URL under the relay's machine prefix: the machine and its route.
func (r *Relay) machineOf(u string) (machine, route string, ok bool) {
	prefix := strings.TrimRight(r.APIOrigin, "/") + RelayPrefix + "/"
	if !strings.HasPrefix(u, prefix) {
		return "", "", false
	}
	rest := u[len(prefix):]
	machine, route, ok = strings.Cut(rest, "/")
	machine = strings.ToLower(machine)
	return machine, route, ok && RelayPathFromHeaders(machine, route) != ""
}

// RoundTrip sends one request to a machine, once the relay is awake (rest.go).
func (r *Relay) RoundTrip(req *http.Request) (*http.Response, error) {
	if _, _, ok := r.machineOf(req.URL.String()); !ok {
		return http.DefaultTransport.RoundTrip(req)
	}
	return r.rested(req)
}

// send sends one request to a machine the way it must leave the page.
func (r *Relay) send(req *http.Request) (*http.Response, error) {
	machine, route, ok := r.machineOf(req.URL.String())
	if !ok {
		return http.DefaultTransport.RoundTrip(req)
	}
	must := req.Context().Value(codeSealedKey{}) != nil
	if code, held := r.Kept.Get(CodeKey(machine)); must && (!held || !codeShape.MatchString(code)) {
		return nil, ErrNotCodeSealed
	}
	if link, err := r.sealed(req.Context(), machine); err != nil {
		return nil, err
	} else if link != nil {
		return r.sendSealed(req, link, "/"+route)
	}
	if must {
		return nil, ErrNotCodeSealed
	}
	out := req.Clone(req.Context())
	u, _ := req.URL.Parse(strings.TrimRight(r.APIOrigin, "/") + RelayPrefix)
	out.URL, out.Host = u, ""
	out.Header.Set(RelayMachineHeader, machine)
	out.Header.Set(RelayRouteHeader, route)
	// Last, so nothing a caller passed may stand in for the session.
	out.Header.Del(RelaySessionHeader)
	if s := r.Session(); s != "" {
		out.Header.Set(RelaySessionHeader, s)
	}
	return r.transport().RoundTrip(out)
}

// Transport is the relay as an http.RoundTripper (core/api's client uses it).
func (r *Relay) Transport() http.RoundTripper { return r }

// sealed is the machine's sealed link: nil (and no error) for the ordinary way.
func (r *Relay) sealed(ctx context.Context, machine string) (*seal2.Link, error) {
	code, ok := r.Kept.Get(CodeKey(machine))
	if !ok || !codeShape.MatchString(code) {
		if r.DeviceSealed(machine) {
			return r.deviceLink(ctx, machine)
		}
		return nil, nil
	}
	_, pinned := r.Kept.Get(pinKey(machine))
	r.mu.Lock()
	if r.links == nil {
		r.links = map[string]*sealLink{}
	}
	held := r.links[machine]
	if held != nil && held.code == code {
		select {
		case <-held.done:
			if held.err == nil && !held.link.Conn.Closed() {
				r.mu.Unlock()
				return held.link, nil
			}
			if held.err != nil && !pinned && time.Since(held.failedAt) < sealRetry(r.fails[machine]) {
				r.mu.Unlock()
				return nil, nil
			}
		default:
			r.mu.Unlock()
			if err := shakenBy(ctx, held); err != nil {
				return nil, err
			}
			if held.err == nil {
				return held.link, nil
			}
			if pinned {
				return nil, held.err
			}
			return nil, nil
		}
	}
	entry := &sealLink{code: code, done: make(chan struct{})}
	r.links[machine] = entry
	r.mu.Unlock()
	carrier := seal2.Carrier{
		URL:        func(p string) string { return r.Base(machine) + p },
		Do:         func(req *http.Request) (*http.Response, error) { return r.carry(machine, req) },
		RetryEvery: r.RetryEvery,
	}
	started, err := r.shaken(entry, func(shake context.Context) (*seal2.Started, error) {
		return seal2.Handshake(shake, carrier, seal2.FromB64u(code))
	})
	r.mu.Lock()
	if r.fails == nil {
		r.fails = map[string]int{}
	}
	if err == nil {
		_ = r.Kept.Set(pinKey(machine), "2")
		entry.link = seal2.RunLink(carrier, started, nil)
		delete(r.fails, machine)
		go r.seekDirect(machine, entry.link)
	} else {
		r.fails[machine]++
		entry.failedAt = time.Now()
	}
	entry.err = err
	close(entry.done)
	r.mu.Unlock()
	if err != nil {
		// A machine never pinned keeps the old plain way; a pinned one never goes plain again.
		if pinned {
			return nil, err
		}
		return nil, nil
	}
	return entry.link, nil
}

// deviceLink is the sandbox's sealed link in device mode, dialled once at a time and again after a
// wait once it failed. It never falls back to plain: a sandbox answers nothing in the clear.
func (r *Relay) deviceLink(ctx context.Context, machine string) (*seal2.Link, error) {
	r.mu.Lock()
	if r.links == nil {
		r.links = map[string]*sealLink{}
	}
	if r.fails == nil {
		r.fails = map[string]int{}
	}
	if held := r.links[machine]; held != nil && held.code == deviceRoad {
		select {
		case <-held.done:
			if held.err == nil && !held.link.Conn.Closed() {
				r.mu.Unlock()
				return held.link, nil
			}
			if held.err != nil && time.Since(held.failedAt) < sealRetry(r.fails[machine]) {
				r.mu.Unlock()
				return nil, held.err
			}
		default:
			r.mu.Unlock()
			if err := shakenBy(ctx, held); err != nil {
				return nil, err
			}
			if held.err != nil {
				return nil, held.err
			}
			return held.link, nil
		}
	}
	entry := &sealLink{code: deviceRoad, done: make(chan struct{})}
	r.links[machine] = entry
	r.mu.Unlock()
	carrier := seal2.Carrier{
		URL:        func(p string) string { return r.Base(machine) + p },
		Do:         func(req *http.Request) (*http.Response, error) { return r.plain(req) },
		RetryEvery: r.RetryEvery,
	}
	started, err := r.shaken(entry, func(shake context.Context) (*seal2.Started, error) {
		d, err := r.Device(shake)
		if err == nil && d == nil {
			err = errors.New("this device has no key")
		}
		if err != nil {
			return nil, err
		}
		p := d.Payload()
		return seal2.HandshakeDevice(shake, carrier, seal2.DeviceSigner{ID: p.ID, JWK: p.JWK, Sign: d.Sign}, machine)
	})
	r.mu.Lock()
	if err == nil {
		entry.link = seal2.RunLink(carrier, started, nil)
		delete(r.fails, machine)
	} else {
		r.fails[machine]++
		entry.failedAt = time.Now()
	}
	entry.err = err
	close(entry.done)
	r.mu.Unlock()
	if err != nil {
		return nil, err
	}
	return entry.link, nil
}

// plain is a relayed request that is never sealed (the ~seal routes themselves).
func (r *Relay) plain(req *http.Request) (*http.Response, error) {
	machine, route, ok := r.machineOf(req.URL.String())
	if !ok {
		return nil, errors.New("not a machine on the relay")
	}
	out := req.Clone(req.Context())
	u, _ := req.URL.Parse(strings.TrimRight(r.APIOrigin, "/") + RelayPrefix)
	out.URL, out.Host = u, ""
	out.Header.Set(RelayMachineHeader, machine)
	out.Header.Set(RelayRouteHeader, route)
	if s := r.Session(); s != "" {
		out.Header.Set(RelaySessionHeader, s)
	}
	return r.transport().RoundTrip(out)
}

func (r *Relay) sendSealed(req *http.Request, link *seal2.Link, path string) (*http.Response, error) {
	headers := map[string]string{}
	for k, v := range req.Header {
		if len(v) > 0 {
			headers[strings.ToLower(k)] = v[0]
		}
	}
	// The relay's session is the relay's: the machine never gets it, sealed or not.
	delete(headers, RelaySessionHeader)
	offered, stream := offersGzip(req), isBridgeStream(req, path)
	if offered {
		headers["accept-encoding"] = "gzip"
	} else if stream {
		headers[streamGzipHeader] = streamGzipEvent
	}
	// The body goes up as it is read (seal2 · FetchFrom): it was read whole up to
	// 8 MB and no further, so a 40 MB file arrived as its first 8 MB, kept as an
	// artifact of that shorter hash. The machine's own cap answers a body too big.
	var body io.Reader
	if req.Body != nil && req.Method != http.MethodGet && req.Method != http.MethodHead {
		body = req.Body
	}
	res, err := link.Conn.FetchFrom(req.Context(), req.Method, path, headers, body)
	if err != nil {
		return nil, err
	}
	h := http.Header{}
	for k, v := range res.Header {
		h.Set(k, v)
	}
	out := &http.Response{StatusCode: res.Status, Status: http.StatusText(res.Status), Header: h, Body: sealedBody{res.Body},
		Request: req, ProtoMajor: 1, ProtoMinor: 1, ContentLength: -1}
	if offered || stream {
		return inflated(out, stream), nil
	}
	return out, nil
}

type sealedBody struct{ s *seal2.Stream }

func (b sealedBody) Read(p []byte) (int, error) { return b.s.Read(p) }
func (b sealedBody) Close() error {
	select {
	case <-b.s.Done():
	default:
		b.s.Abort(seal2.AbortCancel, "the reader stopped")
	}
	return nil
}

// SealedWith says whether the machine's calls go sealed now.
func (r *Relay) SealedWith(machine string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	held := r.links[strings.ToLower(machine)]
	if held == nil {
		return false
	}
	select {
	case <-held.done:
		return held.err == nil && !held.link.Conn.Closed()
	default:
		return false
	}
}

// Forget lets go of every sealed session (signed out).
func (r *Relay) Forget() {
	r.mu.Lock()
	links := r.links
	r.links = nil
	r.helds = nil
	r.mu.Unlock()
	r.steps.forget()
	for _, l := range links {
		select {
		case <-l.done:
			if l.link != nil {
				l.link.Close()
			}
		default:
		}
	}
}

// relaySaid is whether an answer is the relay's own word (machine-relay.ts), not the machine's.
func relaySaid(body []byte, word string) bool {
	var said struct {
		Error any `json:"error"`
	}
	return json.Unmarshal(body, &said) == nil && said.Error == word
}

// machineHTTP is JSON at a machine's base through the relay (account-pair-client.ts · httpAt).
type machineHTTP struct {
	r    *Relay
	base string
}

func (m machineHTTP) do(ctx context.Context, method, path string, body any) Answer {
	var reader io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, m.base+path, reader)
	if err != nil {
		return Answer{}
	}
	if body != nil {
		req.Header.Set("content-type", "application/json")
	}
	res, err := m.r.RoundTrip(req)
	if err != nil {
		return Answer{}
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if !json.Valid(raw) {
		raw = nil
	}
	return Answer{Status: res.StatusCode, Body: raw}
}

func (m machineHTTP) Get(ctx context.Context, path string) Answer { return m.do(ctx, "GET", path, nil) }
func (m machineHTTP) Post(ctx context.Context, path string, body any) Answer {
	return m.do(ctx, "POST", path, body)
}

// MachineHTTP is the JSON door of one machine through the relay.
func (r *Relay) MachineHTTP(machineID string) HTTP { return machineHTTP{r, r.Base(machineID)} }

// registryHTTP is the registry at its API origin with the session as a bearer.
type registryHTTP struct {
	call    Registry
	session func() string
}

func (h registryHTTP) headers() map[string]string {
	if s := h.session(); s != "" {
		return bearer(s)
	}
	return nil
}

func (h registryHTTP) Get(ctx context.Context, path string) Answer {
	return h.call(ctx, "GET", path, nil, h.headers())
}
func (h registryHTTP) Post(ctx context.Context, path string, body any) Answer {
	return h.call(ctx, "POST", path, body, h.headers())
}

// RegistryHTTP is the registry for the pass, with the session.
func RegistryHTTP(call Registry, session func() string) HTTP { return registryHTTP{call, session} }

// OpenSealed opens a stream of kind on the machine's sealed link with these
// fields, and waits for the far end's answer: 200, or an error saying why not.
// A machine with no sealed link here (no connect code kept) has none to open.
func (r *Relay) OpenSealed(ctx context.Context, machine, kind string, fields [][2]string) (*seal2.Stream, error) {
	link, err := r.sealed(ctx, machine)
	if err != nil {
		return nil, err
	}
	if link == nil {
		return nil, errors.New("no sealed link to this machine")
	}
	f := make(seal2.Fields, 0, len(fields))
	for _, kv := range fields {
		f = append(f, seal2.Field{Name: kv[0], Value: kv[1]})
	}
	stream, err := link.Conn.OpenStream(kind, f)
	if err != nil {
		return nil, err
	}
	head, err := stream.WaitHead(ctx)
	if err != nil {
		stream.Abort(seal2.AbortCancel, "no answer")
		return nil, err
	}
	if head.Status != 200 {
		return nil, fmt.Errorf("the machine refused the %s stream (%d)", kind, head.Status)
	}
	return stream, nil
}
