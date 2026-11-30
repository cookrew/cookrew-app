// Package api is the UI's client of a Cookrew machine, desktop and console
// alike, mirroring src/renderer/src/api-base.ts:
//
//   - desktop: the machine is this Mac, at loopback (http://127.0.0.1:8639);
//   - console: the machine is reached through the registry relay at
//     <api origin>/api/m/<machine id>, and changes when another is entered.
//
// The base is read at every request and never kept, so a change of machine
// can never leave a request aimed at the old one.
package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// RouteSchemaParam and RouteSchemaVersion are src/shared/route.ts's
// ROUTE_SCHEMA_PARAM and ROUTE_HTTP_SCHEMA_VERSION.
const (
	RouteSchemaParam   = "route"
	RouteSchemaVersion = 2
	// DesktopBase is this Mac's own server (mobile-ports.ts MOBILE_PORT).
	DesktopBase = "http://127.0.0.1:8639"
)

// ErrNoMachine is a console request made before a machine was entered.
var ErrNoMachine = errors.New("api: no machine is in scope")

// Scope is where the machine in scope answers and which workspace slug the
// client is for ("" at the root and on the console).
type Scope struct {
	Base string
	Slug string
}

// Client talks to the machine in scope.
type Client struct {
	HTTP *http.Client
	// Token, when set, returns the credential for a request (the console's
	// session, a paired phone's token); loopback needs none.
	Token func() string

	mu    sync.RWMutex
	scope Scope
}

// NewDesktop is the client of this Mac.
func NewDesktop() *Client {
	return &Client{HTTP: &http.Client{}, scope: Scope{Base: DesktopBase}}
}

// NewConsole is the console's client; it has no machine until Enter.
func NewConsole(token func() string) *Client {
	return &Client{HTTP: &http.Client{}, Token: token}
}

// Enter puts a machine in scope.
func (c *Client) Enter(s Scope) {
	c.mu.Lock()
	c.scope = s
	c.mu.Unlock()
}

// Scope is the machine in scope now.
func (c *Client) Scope() Scope {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.scope
}

// URL is the absolute address of an /api path on the machine in scope:
// base, then the slug, then the path (data-plane.ts · planePath).
func (c *Client) URL(path string) (string, error) {
	s := c.Scope()
	if s.Base == "" {
		return "", ErrNoMachine
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	scope := ""
	if s.Slug != "" {
		scope = "/" + s.Slug
	}
	return strings.TrimRight(s.Base, "/") + scope + path, nil
}

// WithRouteSchema adds the route schema this client reads to a path, as
// remote-api.ts · routeSchemaPath does for the routes that project one.
func WithRouteSchema(path string) string {
	sep := "?"
	if strings.Contains(path, "?") {
		sep = "&"
	}
	return fmt.Sprintf("%s%s%s=%d", path, sep, RouteSchemaParam, RouteSchemaVersion)
}

func (c *Client) request(ctx context.Context, method, path string, body io.Reader) (*http.Request, error) {
	u, err := c.URL(path)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, method, u, body)
	if err != nil {
		return nil, err
	}
	if c.Token != nil {
		if t := c.Token(); t != "" {
			req.Header.Set("Authorization", "Bearer "+t)
		}
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return req, nil
}

// HTTPError is a response outside 2xx.
type HTTPError struct {
	Status int
	Body   string
}

func (e *HTTPError) Error() string { return fmt.Sprintf("api: %d %s", e.Status, e.Body) }

// Do sends a JSON request and decodes a JSON answer into out (when non-nil).
func (c *Client) Do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = strings.NewReader(string(b))
	}
	req, err := c.request(ctx, method, path, body)
	if err != nil {
		return err
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return &HTTPError{Status: res.StatusCode, Body: strings.TrimSpace(string(b))}
	}
	if out == nil {
		io.Copy(io.Discard, res.Body)
		return nil
	}
	return json.NewDecoder(res.Body).Decode(out)
}

// Bytes GETs path and answers its body as it came.
func (c *Client) Bytes(ctx context.Context, path string) ([]byte, error) {
	req, err := c.request(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, err
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return nil, &HTTPError{Status: res.StatusCode, Body: strings.TrimSpace(string(b))}
	}
	return io.ReadAll(io.LimitReader(res.Body, 16<<20))
}

// Get is Do with GET.
func (c *Client) Get(ctx context.Context, path string, out any) error {
	return c.Do(ctx, http.MethodGet, path, nil, out)
}

// StreamState is the shared stream's link, as remote-api.ts reports it.
type StreamState string

const (
	Live         StreamState = "live"
	Reconnecting StreamState = "reconnecting"
	Failed       StreamState = "failed"
)

// StreamOptions configure Events.
type StreamOptions struct {
	// Path is the stream's /api path ("/api/events").
	Path string
	// OnEvent receives each event.
	OnEvent func(Event)
	// OnState reports the link; Live after a reconnect is the sign that
	// frames may have been lost in the gap.
	OnState func(StreamState)
	// MaxDelay caps the reconnect backoff (default 10s).
	MaxDelay time.Duration
	// KeepInitialSnapshot asks for the initial snapshot on a newly scoped stream.
	KeepInitialSnapshot bool
}

func bootNonce() string {
	b := make([]byte, 16)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// Events holds the shared event stream open until ctx ends, reconnecting
// with backoff. The first connect carries boot=<nonce> so the server skips
// the snapshot the client is already pulling; every reconnect goes without,
// and gets the snapshot, which is how a dropped stream heals.
func (c *Client) Events(ctx context.Context, o StreamOptions) {
	if o.MaxDelay == 0 {
		o.MaxDelay = 10 * time.Second
	}
	state := func(s StreamState) {
		if o.OnState != nil {
			o.OnState(s)
		}
	}
	delay := 500 * time.Millisecond
	first := !o.KeepInitialSnapshot
	for ctx.Err() == nil {
		path := o.Path
		if first {
			sep := "?"
			if strings.Contains(path, "?") {
				sep = "&"
			}
			path += sep + "boot=" + bootNonce()
		}
		path = WithRouteSchema(path)
		first = false
		err := c.streamOnce(ctx, path, o.OnEvent, func() {
			state(Live)
			delay = 500 * time.Millisecond
		}, func(ms int) { delay = time.Duration(ms) * time.Millisecond })
		if ctx.Err() != nil {
			return
		}
		var he *HTTPError
		if errors.As(err, &he) && (he.Status == 401 || he.Status == 403 || he.Status == 404) {
			state(Failed)
			return
		}
		state(Reconnecting)
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		if delay *= 2; delay > o.MaxDelay {
			delay = o.MaxDelay
		}
	}
}

func (c *Client) streamOnce(ctx context.Context, path string, emit func(Event), opened func(), retry func(int)) error {
	req, err := c.request(ctx, http.MethodGet, path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "text/event-stream")
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	// On js/wasm, net/http stops watching the request context once Fetch
	// returns the headers. Close the body explicitly to release a pending read.
	closeBody := sync.OnceFunc(func() { res.Body.Close() })
	stop := context.AfterFunc(ctx, closeBody)
	defer func() {
		stop()
		closeBody()
	}()
	if res.StatusCode/100 != 2 {
		return &HTTPError{Status: res.StatusCode}
	}
	opened()
	if emit == nil {
		emit = func(Event) {}
	}
	return readEvents(res.Body, emit, retry)
}
