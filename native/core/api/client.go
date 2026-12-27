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
	"net/url"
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
	// NoRouteSchema leaves the route schema off its streams: a room member's, whose
	// guest routes take no such query (room-guest-routes.ts · MEMBER_VIEW_ROUTES), and
	// who has no use for the owner's route frames.
	NoRouteSchema bool
	// ReadSilence is how long a GetTaggedGrowing may bring nothing before it ends; 0 is
	// growingReadSilence. Set before the client is used.
	ReadSilence time.Duration

	mu    sync.RWMutex
	scope Scope

	// live is every stream Events holds open now, for Revive.
	liveMu sync.Mutex
	live   map[*liveStream]struct{}
}

// liveStream is one connection of an Events loop: its path, and how to end it.
type liveStream struct {
	path    string
	close   func()
	revived bool
}

// Revive ends every stream Events holds whose path starts with prefix ("" for
// all): each one reconnects at once and starts again from a snapshot. For a
// stream the client cannot trust to be complete any more: a page brought back
// to the front (the renderer's revive), a delta missed (a rev gap).
func (c *Client) Revive(prefix string) {
	c.liveMu.Lock()
	var ends []func()
	for s := range c.live {
		if strings.HasPrefix(s.path, prefix) {
			s.revived = true
			ends = append(ends, s.close)
		}
	}
	c.liveMu.Unlock()
	for _, end := range ends {
		end()
	}
}

func (c *Client) hold(s *liveStream) func() bool {
	c.liveMu.Lock()
	if c.live == nil {
		c.live = map[*liveStream]struct{}{}
	}
	c.live[s] = struct{}{}
	c.liveMu.Unlock()
	return func() bool {
		c.liveMu.Lock()
		defer c.liveMu.Unlock()
		delete(c.live, s)
		return s.revived
	}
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

// Error is what a person can read, since the app shows it as it is ("Could not load the
// roster: …"). Where the machine said why ({"error": …}, {"message": …} or a short plain
// body), its words and nothing after them: a refusal reads the same at the machine's own
// window, on a phone and in the console. Where it said nothing a person can read, the status
// in words with its number. Never the JSON or an HTML page.
func (e *HTTPError) Error() string {
	words, own := e.words()
	if own {
		return words
	}
	return fmt.Sprintf("%s (%d)", words, e.Status)
}

// Message is the answer's words without the status.
func (e *HTTPError) Message() string {
	words, _ := e.words()
	return words
}

// words is the answer's words, and whether they are the machine's own (its body said them)
// rather than the status read aloud.
func (e *HTTPError) words() (string, bool) {
	body := strings.TrimSpace(e.Body)
	var said struct {
		Error   any    `json:"error"`
		Message string `json:"message"`
	}
	if strings.HasPrefix(body, "{") && json.Unmarshal([]byte(body), &said) == nil {
		if text, ok := said.Error.(string); ok && strings.TrimSpace(text) != "" {
			return strings.TrimSpace(text), true
		}
		if strings.TrimSpace(said.Message) != "" {
			return strings.TrimSpace(said.Message), true
		}
	} else if body != "" && len(body) <= 200 && !strings.HasPrefix(body, "<") && !strings.ContainsAny(body, "\n{") {
		return body, true
	}
	switch {
	case e.Status == http.StatusUnauthorized:
		return "Not signed in", false
	case e.Status == http.StatusForbidden:
		return "Not allowed", false
	case e.Status == http.StatusNotFound:
		return "Not found", false
	case e.Status == http.StatusTooManyRequests:
		return "Too many tries; wait a moment", false
	case e.Status >= 500:
		return "The machine could not answer", false
	}
	if text := http.StatusText(e.Status); text != "" {
		return text, false
	}
	return "Unexpected answer", false
}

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
		io.Copy(io.Discard, io.LimitReader(res.Body, unreadMax))
		return nil
	}
	return decodeAnswer(res.Body, out)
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

// Tagged is a JSON answer and the tag that names it.
type Tagged struct {
	Body json.RawMessage
	Tag  string
	// Unchanged: the answer is the one the tag asked with names, and was not sent again.
	Unchanged bool
}

// GetTagged is Get for an answer the caller may hold: asked with the tag it came with, the machine
// answers that nothing changed. The tag goes in the address (http-compress.ts · etagParamOf): a
// browser's page may not send it as a header across origins.
func (c *Client) GetTagged(ctx context.Context, path, tag string) (Tagged, error) {
	return c.getTagged(ctx, path, tag, nil)
}

func (c *Client) getTagged(ctx context.Context, path, tag string, progress func()) (Tagged, error) {
	if tag != "" {
		sep := "?"
		if strings.Contains(path, "?") {
			sep = "&"
		}
		path += sep + "etag=" + url.QueryEscape(tag)
	}
	req, err := c.request(ctx, http.MethodGet, path, nil)
	if err != nil {
		return Tagged{}, err
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return Tagged{}, err
	}
	defer res.Body.Close()
	var body io.Reader = res.Body
	if progress != nil {
		progress()
		body = progressReader{body, progress}
	}
	if tag != "" && res.StatusCode == http.StatusNotModified {
		return Tagged{Tag: tag, Unchanged: true}, nil
	}
	if res.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(body, 4096))
		return Tagged{}, &HTTPError{Status: res.StatusCode, Body: strings.TrimSpace(string(b))}
	}
	out := Tagged{Tag: res.Header.Get("ETag")}
	return out, decodeAnswer(body, &out.Body)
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
	// Query is what this dial says besides (a "k=v&k=v", or ""), asked at each one: what the
	// client holds by then. again is false for a first dial that is to skip its snapshot.
	Query func(again bool) string
	// Opening asks for the opening snapshot as a padded member when the machine supports it.
	Opening OpeningSnapshot
	// KeepInitialSnapshot asks for the initial snapshot on a newly scoped stream.
	KeepInitialSnapshot bool
	// Idle ends a connection that said nothing at all, not even a heartbeat,
	// for this long, and reconnects (default StreamIdle). A link that died
	// without closing (a phone put away, a relay that dropped it) otherwise
	// reads forever and its page freezes on what it last heard.
	Idle time.Duration
}

// StreamIdle is three of the longest heartbeat a stream sends (fleet/routes.ts ·
// FLEET_HEARTBEAT_MS 15 s; mobile-http.ts · SSE_HEARTBEAT_MS 10 s).
const StreamIdle = 45 * time.Second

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
	if o.Idle == 0 {
		o.Idle = StreamIdle
	}
	state := func(s StreamState) {
		if o.OnState != nil {
			o.OnState(s)
		}
	}
	delay := 500 * time.Millisecond
	first := !o.KeepInitialSnapshot
	opening := o.Opening
	if c.NoRouteSchema {
		opening = 0
	}
	for ctx.Err() == nil {
		path := o.Path
		if first {
			sep := "?"
			if strings.Contains(path, "?") {
				sep = "&"
			}
			path += sep + "boot=" + bootNonce()
		}
		if o.Query != nil {
			if q := o.Query(!first); q != "" {
				sep := "?"
				if strings.Contains(path, "?") {
					sep = "&"
				}
				path += sep + q
			}
		}
		if !c.NoRouteSchema {
			path = WithRouteSchema(path)
		}
		if opening != 0 {
			path += "&" + openingSnapshotQuery
		}
		first = false
		held := &liveStream{path: o.Path}
		err := c.streamOnce(ctx, path, o.OnEvent, func() {
			state(Live)
			delay = 500 * time.Millisecond
		}, func(ms int) { delay = time.Duration(ms) * time.Millisecond }, o.Idle, c.hold, held, opening)
		if ctx.Err() != nil {
			return
		}
		if errors.Is(err, errOpeningSnapshot) {
			opening = 0 // retry this stream in the ordinary format
		}
		if errors.Is(err, errEventTooLong) {
			delay = o.MaxDelay // it is likely as long again: not read over and over
		}
		if held.revived {
			// Asked to start again: at once, and from a snapshot.
			state(Reconnecting)
			continue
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

func (c *Client) streamOnce(ctx context.Context, path string, emit func(Event), opened func(), retry func(int), idle time.Duration, hold func(*liveStream) func() bool, held *liveStream, opening OpeningSnapshot) error {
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
	if hold != nil && held != nil {
		held.close = closeBody
		release := hold(held)
		defer release()
	}
	var body io.Reader = res.Body
	if idle > 0 {
		watch := time.AfterFunc(idle, closeBody)
		defer watch.Stop()
		body = &idleReader{r: res.Body, reset: func() { watch.Reset(idle) }}
	}
	if res.StatusCode/100 != 2 {
		return &HTTPError{Status: res.StatusCode}
	}
	opened()
	if emit == nil {
		emit = func(Event) {}
	}
	if opening != 0 {
		return readEventsWith(body, openingEvents(opening, emit), retry, EventMax)
	}
	return readEvents(body, emit, retry)
}

// idleReader restarts the idle watch at every byte that arrives (a heartbeat
// included): only a stream that went fully silent is ended.
type idleReader struct {
	r     io.Reader
	reset func()
}

func (i *idleReader) Read(p []byte) (int, error) {
	n, err := i.r.Read(p)
	if n > 0 {
		i.reset()
	}
	return n, err
}
