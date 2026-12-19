package console

import (
	"context"
	"encoding/json"
	"net/url"
)

// The sentences of console-session.ts, as they are.
const (
	copyNoKey           = "This browser cannot keep a key for Cookrew. Private browsing does this: open the console in a normal window."
	copySignInFirst     = "Sign in first."
	copyNoStartSignIn   = "Sign-in could not start. Try again in a moment."
	copyNoStartGrant    = "Confirming it is you could not start. Try again in a moment."
	copyKeepsNothing    = "This browser keeps nothing for this page, so it could not come back signed in. Private browsing does this."
	copyNotThisTab      = "That sign-in was not started in this browser. Start again here."
	copyTooLong         = "That took too long. Start again."
	copyCancelled       = "Cancelled."
	copyDidNotFinish    = "That did not finish. Try again."
	copyFreshKey        = "This phone was linked to another account. Choose Sign in again: it now has a key of its own."
	copySignInNotFinish = "Sign-in did not finish. Try again."
)

// StartResult is whether the browser is on its way to the auth host.
type StartResult struct {
	OK      bool
	Message string
}

// Grant is the device pass (shared/account-pair.ts · DeviceGrant).
type Grant struct {
	Grant    string  `json:"grant"`
	Exp      float64 `json:"exp"`
	DeviceID string  `json:"deviceId"`
}

// CompleteResult is how a round trip to the auth host ended.
type CompleteResult struct {
	OK       bool
	Intent   string
	ReturnTo string
	Message  string
	Grant    *Grant
}

// Back is what came back to /auth/complete; each Has* false when absent.
type Back struct {
	Code, State, Error string
	HasCode, HasState  bool
	HasError           bool
}

// BackOf reads an auth-complete route.
func BackOf(r Route) Back {
	return Back{r.Code, r.State, r.Error, r.HasCode, r.HasState, r.HasError}
}

// SignIn opens a sign-in on the auth host and goes there.
func (s *Session) SignIn(ctx context.Context, returnTo string) StartResult {
	return s.start(ctx, "sign-in", returnTo)
}

// CreateAccount opens registration on the auth host and returns to this page.
func (s *Session) CreateAccount(ctx context.Context, returnTo string) StartResult {
	return s.start(ctx, "create", returnTo)
}

// PassByPassword is the device pass by password: typed on the auth host, never here.
func (s *Session) PassByPassword(ctx context.Context, returnTo string) StartResult {
	return s.start(ctx, "grant", returnTo)
}

func (s *Session) start(ctx context.Context, intent, returnTo string) StartResult {
	fallback := copyNoStartSignIn
	if intent == "grant" {
		fallback = copyNoStartGrant
	}
	device, err := s.d.Device(ctx)
	if err != nil || device == nil {
		return StartResult{Message: copyNoKey}
	}
	session := ""
	if intent == "grant" {
		if session = s.Fresh(ctx); session == "" {
			return StartResult{Message: copySignInFirst}
		}
	}
	secret, nonce := make([]byte, 32), make([]byte, 16)
	s.d.Random(secret)
	s.d.Random(nonce)
	verifier, state := b64u(secret), b64u(nonce)
	challenge := b64u(sha256Sum([]byte(verifier)))
	payload := device.Payload()
	body := map[string]any{"client": "console", "device": payload, "challenge": challenge, "state": state}
	if intent == "grant" || intent == "create" {
		body["intent"] = intent
	}
	if s.d.AppBack {
		body["collect"] = true
	}
	var headers map[string]string
	if session != "" {
		headers = bearer(session)
	}
	opened := s.d.Registry(ctx, "POST", "/v2/auth/requests", body, headers)
	m := record(opened.Body)
	request, ok1 := str(m, "request")
	authorize, ok2 := str(m, "authorizeUrl")
	if opened.Status != 201 || !ok1 || !ok2 {
		return StartResult{Message: messageOf(opened.Body, fallback)}
	}
	// The one place this page sends the browser: the auth host it was built for, whatever the answer says.
	target, err := url.Parse(authorize)
	if err != nil || target.Scheme == "" || OriginOf(target.Scheme+"://"+target.Host) != s.authOrigin {
		return StartResult{Message: fallback}
	}
	transcript, _ := str(m, "transcript")
	if !IsAuthTranscript(transcript, request, s.authOrigin, payload.ID) {
		return StartResult{Message: fallback}
	}
	sig, err := device.Sign([]byte(transcript))
	if err != nil {
		return StartResult{Message: fallback}
	}
	proved := s.d.Registry(ctx, "POST", "/v2/auth/requests/"+url.PathEscape(request)+"/proof", map[string]string{"signature": b64u(sig)}, nil)
	if proved.Status != 204 {
		return StartResult{Message: messageOf(proved.Body, fallback)}
	}
	kept := pending{State: state, Verifier: verifier, Intent: intent, ReturnTo: SafeReturn(returnTo), At: s.nowMs()}
	if s.d.AppBack {
		kept.Request = request
	}
	if s.keepPending(kept) != nil {
		return StartResult{Message: copyKeepsNothing}
	}
	s.d.Navigate(target.String())
	return StartResult{OK: true}
}

// Complete is the browser back from the auth host with a code.
func (s *Session) Complete(ctx context.Context, back Back) CompleteResult {
	// The round trip this way back belongs to, by its state, among all that wait here.
	var waiting *pending
	if back.HasState {
		for _, one := range s.heldPendings() {
			if one.State == back.State {
				one := one
				waiting = &one
				break
			}
		}
	}
	// Spent or not, a round trip is over once the browser is back, and so are the others started here.
	s.dropPendings()
	returnTo, intent := "/", ""
	if waiting != nil {
		returnTo, intent = waiting.ReturnTo, waiting.Intent
	}
	failed := func(message string) CompleteResult {
		return CompleteResult{Intent: intent, ReturnTo: returnTo, Message: message}
	}
	if waiting == nil || !back.HasState || back.State != waiting.State {
		return failed(copyNotThisTab)
	}
	if s.nowMs()-waiting.At > float64(PendingTTL.Milliseconds()) {
		return failed(copyTooLong)
	}
	if !back.HasCode {
		if back.HasError && back.Error == "cancelled" {
			return failed(copyCancelled)
		}
		return failed(copyDidNotFinish)
	}
	if waiting.Intent == "grant" {
		session := s.Fresh(ctx)
		if session == "" {
			return failed(copySignInFirst)
		}
		spent := s.d.Registry(ctx, "POST", "/v2/auth/token", map[string]string{"code": back.Code, "verifier": waiting.Verifier}, bearer(session))
		m := record(spent.Body)
		g, ok1 := str(m, "grant")
		exp, ok2 := num(m, "exp")
		dev, ok3 := str(m, "deviceId")
		if spent.Status != 201 || !ok1 || !ok2 || !ok3 {
			return failed(messageOf(spent.Body, copyDidNotFinish))
		}
		return CompleteResult{OK: true, Intent: "grant", ReturnTo: returnTo, Grant: &Grant{g, exp, dev}}
	}
	spent := s.d.Registry(ctx, "POST", "/v2/auth/token", map[string]string{"code": back.Code, "verifier": waiting.Verifier}, nil)
	var signedIn *held
	if spent.Status == 201 {
		signedIn = readHeld(spent.Body)
	}
	if signedIn == nil {
		return failed(messageOf(spent.Body, copySignInNotFinish))
	}
	s.mu.Lock()
	fns := s.keep(signedIn)
	s.mu.Unlock()
	call(fns)
	return CompleteResult{OK: true, Intent: "sign-in", ReturnTo: returnTo, Grant: passOf(spent.Body, signedIn.DeviceID)}
}

// SignOut ends the sign-in at the registry; Ended says whether the registry ended it.
// When it could not be told, this browser's key is erased instead.
func (s *Session) SignOut(ctx context.Context) (ended bool) {
	s.mu.Lock()
	wait := s.renewing
	s.mu.Unlock()
	if wait != nil {
		<-wait
	}
	s.mu.Lock()
	s.adoptKept()
	s.mu.Unlock()
	token := s.Fresh(ctx)
	s.mu.Lock()
	who := ""
	if s.held != nil {
		who = s.held.Username
	}
	fns := s.drop(true)
	s.mu.Unlock()
	call(fns)
	if who == "" {
		return true
	}
	if token != "" {
		s.d.Registry(ctx, "DELETE", "/v2/sessions/current", nil, bearer(token))
	}
	if s.endedAtRegistry(ctx, who) {
		return true
	}
	if s.d.ForgetDevice != nil {
		_ = s.d.ForgetDevice()
	}
	return false
}

// Collected is how asking for a collected sign-in went.
type Collected struct {
	CompleteResult
	// Waiting: the browser has not finished yet; ask again later.
	Waiting bool
	// None: there was nothing to collect.
	None bool
}

// Collect takes the sign-in the phone's browser answered (POST /v2/auth/token
// {request, verifier}: 202 waiting, 201 the session, anything else over).
func (s *Session) Collect(ctx context.Context) Collected {
	// The newest round trip the app collects itself (it kept its request).
	var waiting *pending
	held := s.heldPendings()
	for i := len(held) - 1; i >= 0; i-- {
		if held[i].Request != "" {
			waiting = &held[i]
			break
		}
	}
	if waiting == nil || waiting.Request == "" || (waiting.Intent != "sign-in" && waiting.Intent != "grant") {
		return Collected{None: true}
	}
	over := func(message string) Collected {
		s.dropPendings()
		return Collected{CompleteResult: CompleteResult{Intent: waiting.Intent, ReturnTo: waiting.ReturnTo, Message: message}}
	}
	if s.nowMs()-waiting.At > float64(PendingTTL.Milliseconds()) {
		return over(copyTooLong)
	}
	// The device pass is minted for the session that opened its request (registry
	// auth-grant.ts · spendGrant), so a grant is collected holding that session.
	var headers map[string]string
	if waiting.Intent == "grant" {
		session := s.Fresh(ctx)
		if session == "" {
			return over(copySignInFirst)
		}
		headers = bearer(session)
	}
	asked := s.d.Registry(ctx, "POST", "/v2/auth/token", map[string]string{"request": waiting.Request, "verifier": waiting.Verifier}, headers)
	switch {
	case asked.Status == 202:
		return Collected{Waiting: true}
	case asked.Status == 201:
	case asked.Status == 0 || asked.Status == 429 || asked.Status >= 500:
		// Out of reach for now: the request is still the app's to collect.
		return Collected{Waiting: true}
	case asked.Status == 410 && whyOf(asked.Body) == "fresh-key":
		// THE PHONE'S KEY WAS ANOTHER ACCOUNT'S (owner 12-09, iPhone): the page asked for a fresh
		// one. The key goes, and the next sign-in mints a new device for whoever signs in.
		if s.d.ForgetDevice != nil {
			_ = s.d.ForgetDevice()
		}
		return over(copyFreshKey)
	default:
		return over(messageOf(asked.Body, copySignInNotFinish))
	}
	if waiting.Intent == "grant" {
		s.dropPendings()
		m := record(asked.Body)
		g, ok1 := str(m, "grant")
		exp, ok2 := num(m, "exp")
		dev, ok3 := str(m, "deviceId")
		if !ok1 || !ok2 || !ok3 {
			return Collected{CompleteResult: CompleteResult{Intent: "grant", ReturnTo: waiting.ReturnTo, Message: copyDidNotFinish}}
		}
		return Collected{CompleteResult: CompleteResult{OK: true, Intent: "grant", ReturnTo: waiting.ReturnTo, Grant: &Grant{g, exp, dev}}}
	}
	signedIn := readHeld(asked.Body)
	if signedIn == nil {
		return over(copySignInNotFinish)
	}
	s.dropPendings()
	s.mu.Lock()
	fns := s.keep(signedIn)
	s.mu.Unlock()
	call(fns)
	return Collected{CompleteResult: CompleteResult{OK: true, Intent: "sign-in", ReturnTo: waiting.ReturnTo, Grant: passOf(asked.Body, signedIn.DeviceID)}}
}

// passOf is the device pass a sign-in came back with (console-session.ts · passOf;
// registry auth-finish.ts · consolePass): SIGNING IN IS THE PROOF (owner 2026-12-04) —
// a password with its second step, or a passkey, brings this key's pass with it.
// Nil when it brought none, which leaves the gate to ask.
func passOf(body json.RawMessage, deviceID string) *Grant {
	pass := record(record(body)["pass"])
	if pass == nil {
		return nil
	}
	g, ok1 := str(pass, "grant")
	exp, ok2 := num(pass, "exp")
	dev, ok3 := str(pass, "deviceId")
	if !ok1 || !ok2 || !ok3 || dev != deviceID {
		return nil
	}
	return &Grant{g, exp, dev}
}

// whyOf is a refusal's why ("fresh-key", "denied", "expired"), "" for none.
func whyOf(body json.RawMessage) string {
	w, _ := str(record(body), "why")
	return w
}
