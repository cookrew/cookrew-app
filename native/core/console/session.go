package console

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"log"
	"strings"
	"sync"
	"time"
)

// THE CONSOLE'S SESSION (console-session.ts): a fifteen-minute token the page
// holds and sends as a header, renewed with the device key. Signing in never
// happens on this page: it opens a request with its key and a PKCE challenge,
// the person signs in on the auth host, and comes back to /auth/complete with
// a one-use code only the holder of the verifier can spend.

const (
	SessionKey     = "cr_console_session"
	PendingKey     = "cr_console_auth"
	RenewBefore    = 3 * time.Minute
	PendingTTL     = 15 * time.Minute
	deadOnArrival  = 5 * time.Second
	retryRenew     = 30 * time.Second
	RefusedEvery   = 30 * time.Second
	StatusStarting = "starting"
	StatusOut      = "signed-out"
	StatusIn       = "signed-in"
)

// SessionState is who is signed in, as the page knows it.
type SessionState struct {
	Status   string
	Username string
}

type held struct {
	Token    string  `json:"token"`
	Exp      float64 `json:"exp"`
	Username string  `json:"username"`
	DeviceID string  `json:"deviceId"`
}

type pending struct {
	State    string  `json:"state"`
	Verifier string  `json:"verifier"`
	Intent   string  `json:"intent"`
	ReturnTo string  `json:"returnTo"`
	At       float64 `json:"at"`
	// Request is kept when the app collects its own sign-in (SessionDeps.AppBack).
	Request string `json:"request,omitempty"`
}

func readHeld(raw json.RawMessage) *held {
	m := record(raw)
	if m == nil {
		return nil
	}
	t, ok1 := str(m, "token")
	e, ok2 := num(m, "exp")
	u, ok3 := str(m, "username")
	d, ok4 := str(m, "deviceId")
	if !ok1 || !ok2 || !ok3 || !ok4 {
		return nil
	}
	return &held{t, e, u, d}
}

func readPending(raw string) *pending {
	m := record(json.RawMessage(raw))
	if m == nil {
		return nil
	}
	s, ok1 := str(m, "state")
	v, ok2 := str(m, "verifier")
	i, ok3 := str(m, "intent")
	r, ok4 := str(m, "returnTo")
	a, ok5 := num(m, "at")
	if !ok1 || !ok2 || !ok3 || !ok4 || !ok5 || (i != "sign-in" && i != "grant") {
		return nil
	}
	q, _ := str(m, "request")
	return &pending{s, v, i, r, a, q}
}

// PendingMax is how many round trips may wait at once (console-session.ts · PENDING_MAX).
const PendingMax = 4

// readPendings is every round trip a stored value holds: a list, or the one an older page kept.
func readPendings(raw string) []pending {
	var list []json.RawMessage
	if json.Unmarshal([]byte(raw), &list) != nil {
		list = []json.RawMessage{json.RawMessage(raw)}
	}
	out := make([]pending, 0, len(list))
	for _, one := range list {
		if p := readPending(string(one)); p != nil {
			out = append(out, *p)
		}
	}
	return out
}

// heldPendings is every round trip waiting for this browser: in its lasting storage, where they
// wait (console-session.ts, 4d67f6114: coming back from the auth host's COOP page, Chrome can hand the
// tab an older copy of its session storage, without the verifier just written), and the one a page
// from before kept for its tab, read once.
func (s *Session) heldPendings() []pending {
	var out []pending
	for _, kv := range []KV{s.d.Kept, s.d.Pending} {
		if kv == nil {
			continue
		}
		if raw, ok := kv.Get(PendingKey); ok {
			out = append(out, readPendings(raw)...)
		}
	}
	return out
}

// dropPendings ends every waiting round trip: a way back spends its own and ends the rest.
func (s *Session) dropPendings() {
	for _, kv := range []KV{s.d.Kept, s.d.Pending} {
		if kv != nil {
			kv.Remove(PendingKey)
		}
	}
}

// keepPending adds a round trip to the ones waiting (two sign-ins started here both come back,
// f1475bc79): the fresh ones, newest last, at most PendingMax.
func (s *Session) keepPending(p pending) error {
	held := []pending{}
	if raw, ok := s.d.Kept.Get(PendingKey); ok {
		for _, one := range readPendings(raw) {
			if s.nowMs()-one.At <= float64(PendingTTL.Milliseconds()) {
				held = append(held, one)
			}
		}
	}
	held = append(held, p)
	if len(held) > PendingMax {
		held = held[len(held)-PendingMax:]
	}
	raw, err := json.Marshal(held)
	if err != nil {
		return err
	}
	return s.d.Kept.Set(PendingKey, string(raw))
}

// SessionDeps is everything outside the rule.
type SessionDeps struct {
	Registry   Registry
	AuthOrigin string
	Device     func(ctx context.Context) (Device, error)
	// ForgetDevice erases this browser's key; asked only when a sign-out could not be made at the registry.
	ForgetDevice func() error
	// Kept survives the tab (localStorage); Pending lives for the tab (sessionStorage).
	Kept, Pending KV
	Navigate      func(url string)
	Now           func() time.Time
	Random        func([]byte)
	AfterFunc     func(d time.Duration, f func()) (stop func() bool)
	// AppBack: the native phone app, whose page is not in a browser. Its request asks
	// to be COLLECTED (signin-ux 12-08): the phone's browser answers it and is told to go
	// back, and the app takes the session with its own verifier (Session.Collect).
	AppBack bool
}

// Session is the console's session.
type Session struct {
	d          SessionDeps
	authOrigin string

	mu        sync.Mutex
	held      *held
	state     SessionState
	stopTimer func() bool
	renewing  chan struct{}
	renewed   string
	refusedAt time.Time
	listeners map[int]func()
	nextID    int
}

// NewSession makes the session; Boot reads what the page kept.
func NewSession(d SessionDeps) *Session {
	if d.Now == nil {
		d.Now = time.Now
	}
	if d.Random == nil {
		d.Random = func(b []byte) { rand.Read(b) }
	}
	if d.AfterFunc == nil {
		d.AfterFunc = func(dur time.Duration, f func()) func() bool { return time.AfterFunc(dur, f).Stop }
	}
	return &Session{d: d, authOrigin: strings.TrimRight(d.AuthOrigin, "/"), state: SessionState{Status: StatusStarting}, listeners: map[int]func(){}}
}

func (s *Session) nowMs() float64 { return float64(s.d.Now().UnixMilli()) }

// Get is the state now.
func (s *Session) Get() SessionState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state
}

// Subscribe calls fn after every change; the answer unsubscribes.
func (s *Session) Subscribe(fn func()) func() {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := s.nextID
	s.nextID++
	s.listeners[id] = fn
	return func() {
		s.mu.Lock()
		delete(s.listeners, id)
		s.mu.Unlock()
	}
}

// tell sets the state; called with mu held, it answers the listeners to call after unlocking.
func (s *Session) tell(next SessionState) []func() {
	if next == s.state || (next.Status != StatusIn && next.Status == s.state.Status) {
		return nil
	}
	s.state = next
	out := make([]func(), 0, len(s.listeners))
	for _, fn := range s.listeners {
		out = append(out, fn)
	}
	return out
}

func call(fns []func()) {
	for _, fn := range fns {
		fn()
	}
}

func (s *Session) schedule() {
	if s.stopTimer != nil {
		s.stopTimer()
		s.stopTimer = nil
	}
	if s.held == nil {
		return
	}
	wait := time.Duration(max(0, s.held.Exp-s.nowMs()-float64(RenewBefore.Milliseconds()))) * time.Millisecond
	s.stopTimer = s.d.AfterFunc(wait, func() {
		s.mu.Lock()
		s.stopTimer = nil
		s.mu.Unlock()
		s.renew(context.Background())
	})
}

func (s *Session) keep(next *held) []func() {
	s.held = next
	if raw, err := json.Marshal(next); err == nil {
		_ = s.d.Kept.Set(SessionKey, string(raw))
	}
	fns := s.tell(SessionState{StatusIn, next.Username})
	s.schedule()
	return fns
}

// Joined keeps the session a join answered with (console-session.ts · joined):
// the code a computer showed has just joined this browser to the account.
func (s *Session) Joined(token string, exp float64, username, deviceID string) {
	s.mu.Lock()
	fns := s.keep(&held{Token: token, Exp: exp, Username: username, DeviceID: deviceID})
	s.mu.Unlock()
	call(fns)
}

func (s *Session) readKept() *held {
	raw, ok := s.d.Kept.Get(SessionKey)
	if !ok {
		return nil
	}
	return readHeld(json.RawMessage(raw))
}

// drop signs out on this page; what the browser keeps goes with it unless another tab's since.
func (s *Session) drop(always bool) []func() {
	was := s.held
	s.held = nil
	if s.stopTimer != nil {
		s.stopTimer()
		s.stopTimer = nil
	}
	var kept *held
	if !always && was != nil {
		kept = s.readKept()
	}
	if kept == nil || (was != nil && (kept.Token == was.Token || (kept.Username == was.Username && kept.DeviceID == was.DeviceID))) {
		s.d.Kept.Remove(SessionKey)
	}
	return s.tell(SessionState{Status: StatusOut})
}

// adoptKept takes a later token of the same sign-in another tab renewed.
func (s *Session) adoptKept() string {
	kept := s.readKept()
	if s.held == nil || kept == nil || kept.Username != s.held.Username || kept.DeviceID != s.held.DeviceID || kept.Token == s.held.Token || kept.Exp < s.held.Exp {
		return ""
	}
	s.held = kept
	s.schedule()
	return kept.Token
}

// askRenewal asks one renewal with the device key: status 0 when it could not be asked.
func (s *Session) askRenewal(ctx context.Context, username string, device Device) Answer {
	asked := s.d.Registry(ctx, "GET", "/v2/sessions/renew-nonce", nil, nil)
	m := record(asked.Body)
	nonce, ok := str(m, "nonce")
	if asked.Status != 200 || !ok {
		return Answer{}
	}
	id := device.Payload().ID
	sig, err := device.Sign([]byte(RenewMessage(username, id, nonce)))
	if err != nil {
		return Answer{}
	}
	return s.d.Registry(ctx, "POST", "/v2/sessions/renew", map[string]string{"device": id, "nonce": nonce, "sig": b64u(sig)}, nil)
}

// endedAtRegistry asks the key whether the sign-in is really over (it could bring it back).
func (s *Session) endedAtRegistry(ctx context.Context, username string) bool {
	device, err := s.d.Device(ctx)
	if err != nil {
		return false
	}
	for range 2 {
		probe := s.askRenewal(ctx, username, device)
		if probe.Status == 401 {
			return true
		}
		var open *held
		if probe.Status == 201 {
			open = readHeld(probe.Body)
		}
		if open == nil {
			return false
		}
		s.d.Registry(ctx, "DELETE", "/v2/sessions/current", nil, bearer(open.Token))
	}
	return false
}

func (s *Session) retryLater(was *held) string {
	if s.held != was {
		if s.held == nil {
			return ""
		}
		return s.held.Token
	}
	if s.stopTimer != nil {
		s.stopTimer()
	}
	s.stopTimer = s.d.AfterFunc(retryRenew, func() {
		s.mu.Lock()
		s.stopTimer = nil
		s.mu.Unlock()
		s.renew(context.Background())
	})
	if was.Exp-s.nowMs() > float64(deadOnArrival.Milliseconds()) {
		return was.Token
	}
	return ""
}

// renewOnce is the same sign-in, a new fifteen minutes.
func (s *Session) renewOnce(ctx context.Context) string {
	s.mu.Lock()
	if adopted := s.adoptKept(); adopted != "" && s.held != nil && s.held.Exp-s.nowMs() > float64(RenewBefore.Milliseconds()) {
		s.mu.Unlock()
		return adopted
	}
	was := s.held
	s.mu.Unlock()
	if was == nil {
		return ""
	}
	device, err := s.d.Device(ctx)
	if err != nil {
		// Said once a renewal, without any key material: this browser could not load its device key,
		// so no renewal was even asked (12-20, a member's rooms went unread while this failed).
		log.Printf("console: session renewal: this browser's device key could not be read: %v", err)
		return ""
	}
	if device.Payload().ID != was.DeviceID {
		s.mu.Lock()
		fns := s.drop(false)
		s.mu.Unlock()
		call(fns)
		return ""
	}
	renewed := s.askRenewal(ctx, was.Username, device)
	s.mu.Lock()
	token, fns := s.settle(renewed, was)
	s.mu.Unlock()
	call(fns)
	return token
}

// settle takes a renewal's answer; called with mu held.
func (s *Session) settle(renewed Answer, was *held) (string, []func()) {
	var fns []func()
	if renewed.Status == 201 {
		next := readHeld(renewed.Body)
		if s.held != was {
			// Another tab's token was taken up meanwhile: the later of the two is held, neither deleted.
			if next != nil && s.held != nil && s.held.Username == next.Username && s.held.DeviceID == next.DeviceID {
				if next.Exp > s.held.Exp {
					fns = s.keep(next)
				}
				return s.held.Token, fns
			}
			if next != nil {
				go s.d.Registry(context.Background(), "DELETE", "/v2/sessions/current", nil, bearer(next.Token))
			}
			if s.held == nil {
				return "", fns
			}
			return s.held.Token, fns
		}
		if next != nil && next.Username == was.Username && next.DeviceID == was.DeviceID {
			fns = s.keep(next)
			return next.Token, fns
		}
		return s.retryLater(was), fns
	}
	if renewed.Status == 401 {
		if s.held == was {
			fns = s.drop(false)
		}
		return "", fns
	}
	return s.retryLater(was), fns
}

// renew is one renewal at a time: a second ask waits for the first's answer.
func (s *Session) renew(ctx context.Context) string {
	s.mu.Lock()
	if s.renewing != nil {
		wait := s.renewing
		s.mu.Unlock()
		<-wait
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.renewed
	}
	done := make(chan struct{})
	s.renewing = done
	s.mu.Unlock()
	token := s.renewOnce(ctx)
	s.mu.Lock()
	s.renewed = token
	s.renewing = nil
	s.mu.Unlock()
	close(done)
	return token
}

// Token is the session for a request leaving now; "" when there is none the registry would take.
// Usable is Fresh, or, when a renewal could not be had just now, the token still held (as the
// machine list reads with Token): a failed renewal must not make a read go silent while the
// held token is good (QA 0.8.214: a member's rooms were never asked, so no shared room showed).
// A refusal of it is answered with Refused, which renews.
func (s *Session) Usable(ctx context.Context) string {
	if token := s.Fresh(ctx); token != "" {
		return token
	}
	return s.Token()
}

func (s *Session) Token() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.held != nil && s.held.Exp-s.nowMs() > float64(deadOnArrival.Milliseconds()) {
		return s.held.Token
	}
	return ""
}

// Fresh is a token good for a while yet, renewing first if need be; "" when signed out.
func (s *Session) Fresh(ctx context.Context) string {
	s.mu.Lock()
	h := s.held
	s.mu.Unlock()
	if h == nil {
		return ""
	}
	if h.Exp-s.nowMs() > float64(RenewBefore.Milliseconds()) {
		return h.Token
	}
	return s.renew(ctx)
}

// Refused: the registry refused the token. One renewal per while, not per answer.
func (s *Session) Refused() {
	s.mu.Lock()
	if s.adoptKept() != "" {
		s.mu.Unlock()
		return
	}
	if !s.refusedAt.IsZero() && s.d.Now().Sub(s.refusedAt) < RefusedEvery {
		s.mu.Unlock()
		return
	}
	s.refusedAt = s.d.Now()
	s.mu.Unlock()
	go s.renew(context.Background())
}

// Reread follows another tab: a token it renewed, its sign-out or sign-in.
func (s *Session) Reread() {
	s.mu.Lock()
	if s.state.Status == StatusStarting {
		s.mu.Unlock()
		return
	}
	kept := s.readKept()
	var fns []func()
	switch {
	case kept == nil:
		if s.held != nil {
			fns = s.drop(false)
		}
	case s.held == nil:
		s.held = kept
		fns = s.tell(SessionState{StatusIn, kept.Username})
		s.schedule()
	default:
		s.adoptKept()
	}
	s.mu.Unlock()
	call(fns)
}

// Boot reads what the page kept and makes it current.
func (s *Session) Boot(ctx context.Context) {
	s.mu.Lock()
	kept := s.readKept()
	if kept == nil {
		fns := s.drop(false)
		s.mu.Unlock()
		call(fns)
		return
	}
	s.held = kept
	if kept.Exp-s.nowMs() > float64(RenewBefore.Milliseconds()) {
		fns := s.tell(SessionState{StatusIn, kept.Username})
		s.schedule()
		s.mu.Unlock()
		call(fns)
		return
	}
	s.mu.Unlock()
	// Old or ended: the device key says whether the sign-in still stands.
	s.renew(ctx)
	s.mu.Lock()
	var fns []func()
	if s.held != nil {
		fns = s.tell(SessionState{StatusIn, s.held.Username})
	}
	s.mu.Unlock()
	call(fns)
}
