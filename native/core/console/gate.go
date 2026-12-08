package console

import (
	"context"
	"reflect"
	"sync"
	"time"
)

// THE GATE (console-gate.ts): nothing of a machine is drawn before the person
// proves it is them once on this browser (a passkey here, or the account
// password on the auth host), which gives the twelve-hour device pass.

// GateCopy is console-gate.ts · GATE_COPY.
var GateCopy = struct{ NeedsPassword, Unreachable, NoKey, NotThisBrowser string }{
	"This account has no password and no passkey yet. Add one in Account & security, then come back.",
	"Cookrew’s registry is not answering. Try again in a moment.",
	"This browser has no key for Cookrew. Sign in again.",
	"That was confirmed for another browser. Try again here.",
}

// GateWays is how the gate can be opened.
type GateWays struct {
	Passkey, Password bool
	// InBrowser: the account has a passkey this app cannot touch (a phone's app has no
	// WebAuthn); it is touched in the phone's browser, on the auth host's own page, and
	// the app collects the pass (owner 12-09: the card was empty, with nothing to press).
	InBrowser bool
}

// GateState is the gate's state: unknown, closed or open.
type GateState struct {
	Status string
	Ways   *GateWays
	Line   string
	Busy   bool
	Until  float64
}

// GateDeps is everything outside the gate.
type GateDeps struct {
	Registry          HTTP
	DeviceID          func(ctx context.Context) (string, error)
	Passkey           Passkey
	Grants            GrantStore
	PasswordElsewhere func(ctx context.Context, returnTo string) StartResult
	Now               func() time.Time
	AfterFunc         func(time.Duration, func()) func() bool
}

// Gate is the device pass's gate.
type Gate struct {
	d GateDeps

	mu         sync.Mutex
	state      GateState
	options    *GrantOptions
	closing    func() bool
	generation int
	listeners  map[int]func()
	nextID     int
}

// NewGate makes a gate in the unknown state.
func NewGate(d GateDeps) *Gate {
	if d.Now == nil {
		d.Now = time.Now
	}
	if d.AfterFunc == nil {
		d.AfterFunc = func(dur time.Duration, f func()) func() bool { return time.AfterFunc(dur, f).Stop }
	}
	return &Gate{d: d, state: GateState{Status: "unknown"}, listeners: map[int]func(){}}
}

func (g *Gate) Get() GateState {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.state
}

func (g *Gate) Subscribe(fn func()) func() {
	g.mu.Lock()
	defer g.mu.Unlock()
	id := g.nextID
	g.nextID++
	g.listeners[id] = fn
	return func() {
		g.mu.Lock()
		delete(g.listeners, id)
		g.mu.Unlock()
	}
}

// set is called with mu held and answers the listeners to call once unlocked.
func (g *Gate) set(next GateState) []func() {
	if reflect.DeepEqual(next, g.state) {
		return nil
	}
	g.state = next
	out := make([]func(), 0, len(g.listeners))
	for _, fn := range g.listeners {
		out = append(out, fn)
	}
	return out
}

func (g *Gate) waysOf(o *GrantOptions) *GateWays {
	if o == nil {
		return nil
	}
	hasPasskey := len(o.Passkey) > 0 && string(o.Passkey) != "null"
	here := g.d.Passkey != nil
	return &GateWays{Passkey: o.Methods.Passkey && hasPasskey && here, Password: o.Methods.Password, InBrowser: o.Methods.Passkey && hasPasskey && !here}
}

func (g *Gate) closed(line string, busy bool) []func() {
	if line == "" && g.options != nil && g.options.NeedsPassword {
		line = GateCopy.NeedsPassword
	}
	return g.set(GateState{Status: "closed", Ways: g.waysOf(g.options), Line: line, Busy: busy})
}

func (g *Gate) askWays(ctx context.Context, mine int) {
	asked := AskGrantOptions(ctx, g.d.Registry)
	g.mu.Lock()
	if mine != g.generation {
		g.mu.Unlock()
		return
	}
	g.options = asked
	line := ""
	if asked == nil {
		line = GateCopy.Unreachable
	}
	fns := g.closed(line, false)
	g.mu.Unlock()
	call(fns)
}

func (g *Gate) open(grant *Grant) []func() {
	// An open gate ends every look started before it: a slow ask for the ways in, begun
	// while no pass was held, must not close it when it comes back (seen 12-08: the phone
	// app collected its sign-in with the pass, and the session's own check shut the gate).
	g.generation++
	if g.closing != nil {
		g.closing()
	}
	wait := time.Duration(max(0, grant.Exp-float64(g.d.Now().UnixMilli())-float64(GrantMargin.Milliseconds()))) * time.Millisecond
	g.closing = g.d.AfterFunc(wait, func() {
		g.mu.Lock()
		g.closing = nil
		g.mu.Unlock()
		g.Check(context.Background())
	})
	return g.set(GateState{Status: "open", Until: grant.Exp})
}

// Check looks: open with a pass held here, else closed with the ways to open it.
func (g *Gate) Check(ctx context.Context) {
	g.mu.Lock()
	mine := g.generation
	g.mu.Unlock()
	deviceID, err := g.d.DeviceID(ctx)
	g.mu.Lock()
	if mine != g.generation {
		g.mu.Unlock()
		return
	}
	if err != nil || deviceID == "" {
		g.options = nil
		fns := g.closed(GateCopy.NoKey, false)
		g.mu.Unlock()
		call(fns)
		return
	}
	if held := HeldGrant(g.d.Grants, deviceID, g.d.Now()); held != nil {
		fns := g.open(held)
		g.mu.Unlock()
		call(fns)
		return
	}
	if g.closing != nil {
		g.closing()
		g.closing = nil
	}
	g.mu.Unlock()
	g.askWays(ctx, mine)
}

// WithPasskey opens the gate with a passkey touched here.
func (g *Gate) WithPasskey(ctx context.Context) {
	g.mu.Lock()
	if g.state.Status != "closed" || g.state.Busy {
		g.mu.Unlock()
		return
	}
	need := g.options == nil
	g.mu.Unlock()
	if need {
		g.mu.Lock()
		mine := g.generation
		g.mu.Unlock()
		g.askWays(ctx, mine)
	}
	g.mu.Lock()
	if g.options == nil || !g.waysOf(g.options).Passkey {
		g.mu.Unlock()
		return
	}
	mine, options := g.generation, g.options
	fns := g.closed("", true)
	g.mu.Unlock()
	call(fns)
	result := ProveForGrant(ctx, g.d.Registry, g.d.Grants, g.d.Passkey, options)
	g.mu.Lock()
	if mine != g.generation {
		g.mu.Unlock()
		return
	}
	g.mu.Unlock()
	switch result.Kind {
	case "granted":
		g.Check(ctx)
		return
	case "cancelled":
		g.mu.Lock()
		fns := g.closed("", false)
		g.mu.Unlock()
		call(fns)
		return
	}
	said := result.Message
	if result.Kind == "needs-password" {
		said = GateCopy.NeedsPassword
	}
	next := AskGrantOptions(ctx, g.d.Registry)
	g.mu.Lock()
	if mine != g.generation {
		g.mu.Unlock()
		return
	}
	g.options = next
	fns = g.closed(said, false)
	g.mu.Unlock()
	call(fns)
}

// WithPassword sends the browser to the auth host to type the password there.
func (g *Gate) WithPassword(ctx context.Context, returnTo string) {
	g.mu.Lock()
	if g.state.Status != "closed" || g.state.Busy {
		g.mu.Unlock()
		return
	}
	mine := g.generation
	fns := g.closed("", true)
	g.mu.Unlock()
	call(fns)
	started := g.d.PasswordElsewhere(ctx, returnTo)
	g.mu.Lock()
	if mine != g.generation {
		g.mu.Unlock()
		return
	}
	if !started.OK {
		fns = g.closed(started.Message, false)
		g.mu.Unlock()
		call(fns)
		return
	}
	g.mu.Unlock()
	// On its way to the auth host; a page that stays (a blocked navigation) gets its buttons back.
	g.d.AfterFunc(4*time.Second, func() {
		g.mu.Lock()
		var fns []func()
		if mine == g.generation && g.state.Status == "closed" && g.state.Busy {
			fns = g.closed("", false)
		}
		g.mu.Unlock()
		call(fns)
	})
}

// Took keeps a pass the auth host handed back, if it is this browser's.
func (g *Gate) Took(ctx context.Context, grant Grant) {
	deviceID, err := g.d.DeviceID(ctx)
	if err != nil || deviceID == "" || grant.DeviceID != deviceID {
		g.mu.Lock()
		var fns []func()
		if g.state.Status != "open" {
			fns = g.closed(GateCopy.NotThisBrowser, false)
		}
		g.mu.Unlock()
		call(fns)
		return
	}
	g.d.Grants.Write(grant)
	g.Check(ctx)
}

// Forget closes the gate for nobody: signed out, the pass goes.
func (g *Gate) Forget() {
	g.mu.Lock()
	g.generation++
	if g.closing != nil {
		g.closing()
		g.closing = nil
	}
	g.options = nil
	g.d.Grants.Clear()
	fns := g.set(GateState{Status: "unknown"})
	g.mu.Unlock()
	call(fns)
}
