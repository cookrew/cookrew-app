package console

import (
	"context"
	"encoding/json"
	"math"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf16"
)

// CLOUD SANDBOXES FROM THE CONSOLE (console/console-cloud-sandboxes.ts over
// shared/cloud-sandboxes.ts · createCloudSandboxes): which providers offer
// sandboxes, an order, this user's orders, an end — the registry's user
// routes with the console's session. Each answer is the CloudAnswer the
// desktop's daemon writes for the same channel ({ok, value} | {ok:false, why}),
// so the Devices level's panel (app/sandbox_panel.go) reads both alike; the
// methods are source.CloudSandboxes's.

// Sandboxes is the console's transport for them.
type Sandboxes struct {
	Registry Registry
	// Fresh is a session good for a while yet ("" when signed out).
	Fresh func(ctx context.Context) string
	// Refused: the registry turned the session away.
	Refused func()
}

// Sandboxes is this console's (ConsoleDeviceCanvas.tsx · consoleCloudSandboxes(registry, session)).
func (c *Console) Sandboxes() *Sandboxes {
	return &Sandboxes{Registry: c.Registry, Fresh: c.Session.Fresh, Refused: func() { go c.Session.Refused() }}
}

// cloud-words.ts · SANDBOX_ORDER_WORDS, REGISTRY_WORDS
const (
	sandboxLimit       = "You already have a cloud sandbox. Remove it first."
	sandboxFull        = "Every cloud sandbox is taken right now. Try again later."
	sandboxGone        = "That server is not offering sandboxes now."
	sandboxDevice      = "A sandbox cannot order sandboxes."
	sandboxNotOrder    = "That is not one of your cloud sandboxes."
	sandboxBadOrder    = "That order could not be sent: check its name and first task."
	sandboxUnreadable  = "cookrew.dev answered something this app could not read."
	registryOffline    = "cookrew.dev did not answer."
	registrySignedOut  = "Sign in on this computer first."
	registryExpired    = "This computer’s session ended; sign in again."
	firstTaskMax       = 2000
	sandboxNameMax     = 60
	providerWordMax    = 64
	providerNameMax    = 80
	providerModelMax   = 128
	orderTextMax       = 2000
	sentenceMax        = 200
	refusalCodeMax     = 64
	reasonOffline      = "offline"
	reasonSessionEnded = "session-expired"
)

var (
	sandboxIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	controlRe   = regexp.MustCompile(`[\x00-\x1f\x7f-\x{9f}]`)
	orderStates = map[string]bool{"queued": true, "starting": true, "joined": true, "ready": true, "failed": true, "ending": true, "ended": true}
)

// regAnswer is console-cloud-sandboxes.ts's registry answer: reason set when it was never asked.
type regAnswer struct {
	reason string
	status int
	body   json.RawMessage
}

func (s *Sandboxes) call(ctx context.Context, method, path string, body any) regAnswer {
	token := s.Fresh(ctx)
	if token == "" {
		return regAnswer{reason: reasonSessionEnded}
	}
	a := s.Registry(ctx, method, path, body, map[string]string{"authorization": "Bearer " + token})
	if a.Status == 401 && s.Refused != nil {
		s.Refused()
	}
	if a.Status == 0 {
		return regAnswer{reason: reasonOffline}
	}
	return regAnswer{status: a.Status, body: a.Body}
}

func cloudOK(v any) json.RawMessage {
	b, _ := json.Marshal(map[string]any{"ok": true, "value": v})
	return b
}

func cloudNo(why string) json.RawMessage {
	b, _ := json.Marshal(map[string]any{"ok": false, "why": why})
	return b
}

// unreachedWords is cloud-registry.ts · unreachedWords.
func unreachedWords(reason string) string {
	switch reason {
	case "no_account":
		return registrySignedOut
	case reasonSessionEnded:
		return registryExpired
	}
	return registryOffline
}

// ShownSentence is cloud.ts · shownSentence: control characters to spaces,
// trimmed, 200 UTF-16 units at most; "" for none.
func ShownSentence(raw json.RawMessage) (string, bool) {
	var v string
	if !isJSONString(raw) || json.Unmarshal(raw, &v) != nil {
		return "", false
	}
	clean := jsTrim(controlRe.ReplaceAllString(v, " "))
	if clean == "" {
		return "", false
	}
	return jsSlice(clean, sentenceMax), true
}

func isJSONString(raw json.RawMessage) bool {
	t := strings.TrimLeft(string(raw), " \t\r\n")
	return strings.HasPrefix(t, `"`)
}

func u16n(s string) int { return len(utf16.Encode([]rune(s))) }

// jsString is a JSON string 1..max UTF-16 units long (cloud.ts · isString, cloud-sandboxes.ts · word).
func jsString(raw json.RawMessage, max int) (string, bool) {
	var v string
	if raw == nil || !isJSONString(raw) || json.Unmarshal(raw, &v) != nil {
		return "", false
	}
	n := u16n(v)
	return v, n > 0 && n <= max
}

// jsCount is a finite number ≥ 0 (cloud.ts · isCount).
func jsCount(raw json.RawMessage) (float64, bool) {
	t := strings.TrimSpace(string(raw))
	if t == "" || !(t[0] == '-' || (t[0] >= '0' && t[0] <= '9')) {
		return 0, false
	}
	var v float64
	if json.Unmarshal(raw, &v) != nil || math.IsInf(v, 0) || math.IsNaN(v) {
		return 0, false
	}
	return v, v >= 0
}

// row is a JSON object (not an array).
func row(raw json.RawMessage) (map[string]json.RawMessage, bool) {
	t := strings.TrimLeft(string(raw), " \t\r\n")
	if !strings.HasPrefix(t, "{") {
		return nil, false
	}
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return nil, false
	}
	return m, true
}

func isTrue(raw json.RawMessage) bool { return strings.TrimSpace(string(raw)) == "true" }

// cloudRefusalOf is cloud-registry.ts · refusalOf.
func cloudRefusalOf(body json.RawMessage) (code string, hasCode bool, message string, hasMessage bool) {
	t := strings.TrimLeft(string(body), " \t\r\n")
	var m map[string]json.RawMessage
	if strings.HasPrefix(t, "{") {
		json.Unmarshal(body, &m)
	}
	var c string
	if raw := m["error"]; isJSONString(raw) && json.Unmarshal(raw, &c) == nil && u16n(c) <= refusalCodeMax {
		code, hasCode = c, true
	}
	message, hasMessage = ShownSentence(m["message"])
	return
}

// saidNo is cloud-registry.ts · saidNo.
func saidNo(status int, body json.RawMessage) string {
	code, hasCode, message, hasMessage := cloudRefusalOf(body)
	if status == 401 && (!hasCode || code == "unauthenticated") {
		return registryExpired
	}
	if hasMessage {
		return message
	}
	said := "http " + itoa(status)
	if hasCode {
		if shown, ok := ShownSentence(json.RawMessage(quote(code))); ok {
			said = shown
		}
	}
	return "cookrew.dev said no (" + said + ")."
}

func quote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

// orderRefusal is cloud-sandboxes.ts · orderRefusal.
func orderRefusal(status int, body json.RawMessage) string {
	code, _, _, _ := cloudRefusalOf(body)
	switch {
	case code == "limit" || status == 409:
		return sandboxLimit
	case code == "full" || status == 503:
		return sandboxFull
	case code == "not_found" || status == 404:
		return sandboxGone
	case code == "sandbox_device":
		return sandboxDevice
	}
	return saidNo(status, body)
}

// ProviderOffer is cloud.ts · ProviderOffer.
type ProviderOffer struct {
	Account   string `json:"account"`
	DeviceID  string `json:"deviceId"`
	Name      string `json:"name"`
	Official  bool   `json:"official"`
	Online    bool   `json:"online"`
	Sandboxes *struct {
		Capacity   float64 `json:"capacity"`
		Free       float64 `json:"free"`
		LifetimeMs float64 `json:"lifetimeMs"`
	} `json:"sandboxes"`
	Models *struct {
		Origin string   `json:"origin"`
		Models []string `json:"models"`
	} `json:"models"`
}

// ParseProviderOffer is cloud-sandboxes.ts · parseProviderOffer.
func ParseProviderOffer(raw json.RawMessage) (ProviderOffer, bool) {
	var o ProviderOffer
	m, ok := row(raw)
	if !ok {
		return o, false
	}
	account, ok1 := jsString(m["account"], providerWordMax)
	device, ok2 := jsString(m["deviceId"], providerWordMax)
	name, ok3 := ShownSentence(m["name"])
	if !ok1 || !ok2 || !ok3 {
		return o, false
	}
	o.Account, o.DeviceID, o.Name = account, device, jsSlice(name, providerNameMax)
	o.Official, o.Online = isTrue(m["official"]), isTrue(m["online"])
	if s, ok := row(m["sandboxes"]); ok {
		capacity, a := jsCount(s["capacity"])
		free, b := jsCount(s["free"])
		life, c := jsCount(s["lifetimeMs"])
		if a && b && c {
			o.Sandboxes = &struct {
				Capacity   float64 `json:"capacity"`
				Free       float64 `json:"free"`
				LifetimeMs float64 `json:"lifetimeMs"`
			}{capacity, free, life}
		}
	}
	if md, ok := row(m["models"]); ok {
		var origin string
		var list []json.RawMessage
		lt := strings.TrimLeft(string(md["models"]), " \t\r\n")
		if isJSONString(md["origin"]) && json.Unmarshal(md["origin"], &origin) == nil && strings.HasPrefix(lt, "[") && json.Unmarshal(md["models"], &list) == nil {
			names := []string{}
			all := true
			for _, one := range list {
				n, ok := jsString(one, providerModelMax)
				if !ok {
					all = false
					break
				}
				names = append(names, n)
			}
			if all {
				o.Models = &struct {
					Origin string   `json:"origin"`
					Models []string `json:"models"`
				}{origin, names}
			}
		}
	}
	return o, true
}

// SandboxOrder is cloud.ts · SandboxOrder.
type SandboxOrder struct {
	ID       string `json:"id"`
	User     string `json:"user"`
	Provider struct {
		Account  string `json:"account"`
		DeviceID string `json:"deviceId"`
	} `json:"provider"`
	Name      string  `json:"name"`
	FirstTask *string `json:"firstTask"`
	State     string  `json:"state"`
	DeviceID  *string `json:"deviceId"`
	Error     *string `json:"error"`
	CreatedAt float64 `json:"createdAt"`
	EndsAt    float64 `json:"endsAt"`
}

// ParseSandboxOrder is cloud.ts · parseSandboxOrder.
func ParseSandboxOrder(raw json.RawMessage) (SandboxOrder, bool) {
	var o SandboxOrder
	t := strings.TrimLeft(string(raw), " \t\r\n")
	var m map[string]json.RawMessage
	if strings.HasPrefix(t, "[") {
		m = map[string]json.RawMessage{} // an array: an object with none of the fields
	} else if mm, ok := row(raw); ok {
		m = mm
	} else {
		return o, false
	}
	id, a := jsString(m["id"], 64)
	user, b := jsString(m["user"], 64)
	p, c := row(m["provider"])
	if !a || !b || !c {
		return o, false
	}
	pa, d := jsString(p["account"], 64)
	pd, e := jsString(p["deviceId"], 64)
	name, f := jsString(m["name"], 80)
	var state string
	g := isJSONString(m["state"]) && json.Unmarshal(m["state"], &state) == nil && orderStates[state]
	created, h := jsCount(m["createdAt"])
	ends, i := jsCount(m["endsAt"])
	if !d || !e || !f || !g || !h || !i {
		return o, false
	}
	o.ID, o.User, o.Name, o.State, o.CreatedAt, o.EndsAt = id, user, name, state, created, ends
	o.Provider.Account, o.Provider.DeviceID = pa, pd
	if v, ok := jsString(m["firstTask"], orderTextMax); ok {
		o.FirstTask = &v
	}
	if v, ok := jsString(m["deviceId"], 64); ok {
		o.DeviceID = &v
	}
	if v, ok := ShownSentence(m["error"]); ok {
		o.Error = &v
	}
	return o, true
}

// listOf reads {<key>: [...]} from a 200 (cloud-sandboxes.ts · providers, orders).
func listOf(a regAnswer, key string) ([]json.RawMessage, string) {
	if a.reason != "" {
		return nil, unreachedWords(a.reason)
	}
	if a.status != 200 {
		return nil, saidNo(a.status, a.body)
	}
	m, ok := row(a.body)
	var list []json.RawMessage
	if !ok || !strings.HasPrefix(strings.TrimLeft(string(m[key]), " \t\r\n"), "[") || json.Unmarshal(m[key], &list) != nil {
		return nil, sandboxUnreadable
	}
	return list, ""
}

// SandboxProviders is CloudSandboxes · providers.
func (s *Sandboxes) SandboxProviders(ctx context.Context) (json.RawMessage, error) {
	list, why := listOf(s.call(ctx, "GET", "/v2/providers", nil), "providers")
	if why != "" {
		return cloudNo(why), nil
	}
	out := []ProviderOffer{}
	for _, one := range list {
		if o, ok := ParseProviderOffer(one); ok {
			out = append(out, o)
		}
	}
	return cloudOK(out), nil
}

// SandboxOrders is CloudSandboxes · orders.
func (s *Sandboxes) SandboxOrders(ctx context.Context) (json.RawMessage, error) {
	list, why := listOf(s.call(ctx, "GET", "/v2/me/cloud-sandboxes", nil), "orders")
	if why != "" {
		return cloudNo(why), nil
	}
	out := []SandboxOrder{}
	for _, one := range list {
		if o, ok := ParseSandboxOrder(one); ok {
			out = append(out, o)
		}
	}
	return cloudOK(out), nil
}

// SandboxOrder is CloudSandboxes · order({provider, firstTask}).
func (s *Sandboxes) SandboxOrder(ctx context.Context, provider, firstTask string) (json.RawMessage, error) {
	if !sandboxIDRe.MatchString(provider) {
		return cloudNo(sandboxBadOrder), nil
	}
	body := map[string]string{"provider": provider}
	if task := jsTrim(firstTask); task != "" {
		body["firstTask"] = jsSlice(task, firstTaskMax)
	}
	a := s.call(ctx, "POST", "/v2/me/cloud-sandboxes", body)
	if a.reason != "" {
		return cloudNo(unreachedWords(a.reason)), nil
	}
	if a.status != 201 {
		return cloudNo(orderRefusal(a.status, a.body)), nil
	}
	made, ok := ParseSandboxOrder(a.body)
	if !ok {
		return cloudNo(sandboxUnreadable), nil
	}
	return cloudOK(made), nil
}

// SandboxEnd is CloudSandboxes · end(id): the order as ending; null for one already ended.
func (s *Sandboxes) SandboxEnd(ctx context.Context, id string) (json.RawMessage, error) {
	if !sandboxIDRe.MatchString(id) {
		return cloudNo(sandboxNotOrder), nil
	}
	a := s.call(ctx, "DELETE", "/v2/me/cloud-sandboxes/"+url.PathEscape(id), nil)
	if a.reason != "" {
		return cloudNo(unreachedWords(a.reason)), nil
	}
	if a.status == 204 {
		return cloudOK(nil), nil
	}
	if a.status != 202 && a.status != 200 {
		if a.status == 404 {
			return cloudNo(sandboxNotOrder), nil
		}
		return cloudNo(saidNo(a.status, a.body)), nil
	}
	ending, ok := ParseSandboxOrder(a.body)
	if !ok {
		return cloudNo(sandboxUnreadable), nil
	}
	return cloudOK(ending), nil
}
