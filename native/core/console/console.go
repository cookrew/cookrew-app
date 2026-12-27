package console

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Platform is what the page is given by where it runs (console-wiring.ts · build).
type Platform struct {
	Config Config
	// Kept is the browser's lasting storage; Pending this tab's.
	Kept, Pending KV
	Devices       DeviceStore
	UserAgent     string
	// Navigate sends the browser to the auth host.
	Navigate func(url string)
	// Passkey is the browser's WebAuthn, nil where there is none.
	Passkey Passkey
	// Client carries the page's requests (tests: a client of local servers).
	Client *http.Client
	Router Router
	Now    func() time.Time
	// RetryEvery shortens the sealed carrier's waits (tests).
	RetryEvery time.Duration
	// AppBack: the code comes back by the app's scheme, not to a page (SessionDeps.AppBack).
	AppBack bool
	// Direct opens a machine's direct line (direct.go · RTCDirect); nil keeps every session on the relay (tests).
	Direct DirectDial
	// SignedOut is told that nobody is signed in: what this device holds of the person's outside Kept and
	// Pending goes. It may be told again, and must not block. nil where there is nothing.
	SignedOut func()
	// Network names the network this device is on (Relay.Network); nil where nothing tells (a page).
	Network func() string
}

// Console is the page's parts.
type Console struct {
	Config  Config
	Session *Session
	Gate    *Gate
	Devices *Devices
	// Registry is the page's own door to the registry's API, without a session
	// (the push calls add their bearer themselves; console-push.ts).
	Registry Registry
	Runtime  *Runtime
	Relay    *Relay
	Calls    *Calls
	Accounts *AccountReader
	Router   Router
	Kept     KV

	platform Platform
	mu       sync.Mutex
	minted   Device
	onScope  func(machineID string)
	inScope  string
}

// machineKeys is everything this browser keeps for a machine (console-wiring.ts · MACHINE_KEYS).
var machineKeys = []string{TokenPrefix, "cookrew.seat:", CodePrefix, "cookrew-pairing-token"}

// New wires the console.
func New(p Platform) *Console {
	if p.Now == nil {
		p.Now = time.Now
	}
	if p.Client == nil {
		// The default transport, on connections the relay can leave (lines.go · Renew).
		p.Client = &http.Client{Transport: &Lines{}}
	}
	c := &Console{Config: p.Config, Router: p.Router, Kept: p.Kept, platform: p}
	registry := RegistryAt(p.Config.APIOrigin, p.Client)
	c.Registry = registry
	c.Session = NewSession(SessionDeps{
		Registry: registry, AuthOrigin: p.Config.AuthOrigin, Device: c.device,
		ForgetDevice: func() error {
			c.mu.Lock()
			c.minted = nil
			c.mu.Unlock()
			return p.Devices.Clear()
		},
		Kept: p.Kept, Pending: p.Pending, Navigate: p.Navigate, Now: p.Now, AppBack: p.AppBack,
	})
	signedIn := func() bool { return c.Session.Get().Status == StatusIn }
	c.Relay = &Relay{APIOrigin: p.Config.APIOrigin, Session: c.Session.Token, Refused: c.Session.Refused, Kept: p.Kept, Client: p.Client, RetryEvery: p.RetryEvery,
		Device: c.device, Direct: p.Direct, Network: p.Network}
	grants := keptForSomebody{KVGrants{p.Kept}, signedIn}
	regHTTP := RegistryHTTP(registry, c.Session.Token)
	c.Gate = NewGate(GateDeps{
		Registry: regHTTP,
		DeviceID: func(ctx context.Context) (string, error) {
			d, err := c.device(ctx)
			if err != nil {
				return "", err
			}
			return d.Payload().ID, nil
		},
		Passkey: p.Passkey, Grants: grants, Now: p.Now,
		PasswordElsewhere: func(ctx context.Context, returnTo string) StartResult { return c.Session.PassByPassword(ctx, returnTo) },
	})
	enter := func(ctx context.Context, id string) Entered {
		// The code a pairing handed over for this machine is filed before its door is asked (handed-code.ts).
		LandHandedCode(id, p.Pending, p.Kept)
		d, err := c.device(ctx)
		if err != nil {
			d = nil
		}
		// One machine turning the pass away does not take it from the others.
		entered := EnterWithGrant(ctx, c.Relay.MachineHTTP(id), d, keepOnRegrant{grants}, id, p.Now())
		return WithSealReason(entered, HoldsCode(p.Kept, id))
	}
	c.Calls = &Calls{Relay: c.Relay, Kept: p.Kept, Enter: enter, SignedIn: signedIn,
		Land: func(id string) { LandHandedCode(id, p.Pending, p.Kept) }}
	c.Accounts = &AccountReader{Origin: p.Config.APIOrigin, Session: c.Session.Token, Client: p.Client, Now: p.Now, OnRead: c.Relay.Learn}
	c.Devices = NewDevices(DevicesDeps{
		Account: func(ctx context.Context) AccountAnswer {
			if c.Session.Fresh(ctx) == "" {
				if c.Session.Get().Status == StatusOut {
					return AccountAnswer{Reason: "signed-out"}
				}
				return AccountAnswer{Reason: "offline"}
			}
			return c.Accounts.Read(ctx, "", 0)
		},
		FleetOf:     c.Calls.FleetOf,
		Why:         c.Calls.Why,
		GateOpen:    func() bool { return c.Gate.Get().Status == "open" },
		OnReproof:   func() { go c.Gate.Check(context.Background()) },
		OnSignedOut: c.Session.Refused,
	})
	c.Runtime = NewRuntime(RuntimeDeps{
		Session: c.Session, Gate: c.Gate, Devices: c.Devices, Router: p.Router, Now: p.Now,
		OpenDoor: c.openDoor,
		// The key alone: the door is asked again at once, sealed with the machine's connect code; and its pin
		// outlives a refusal, or a machine reached sealed could be reached in the clear after one.
		ForgetDoor: func(id string) {
			p.Kept.Remove(TokenKey(id))
		},
		EnterScope: c.enterScope,
		TakeSeat: func(ws string) {
			// The seat is taken by the machine's own app once it is entered (device-seat.ts).
		},
		ForgetMachines: func() {
			// Signed out: a code still waiting in this tab is nobody's (handed-code.ts · forgetHandedCode).
			if p.Pending != nil {
				p.Pending.Remove(HandedCodeKey)
			}
			c.Relay.Forget()
			c.Calls.Forget()
			for _, k := range p.Kept.Keys() {
				for _, prefix := range machineKeys {
					if strings.HasPrefix(k, prefix) {
						p.Kept.Remove(k)
					}
				}
			}
			if p.SignedOut != nil {
				p.SignedOut()
			}
		},
	})
	return c
}

// device is this browser's key, minted the first time it is needed.
func (c *Console) device(ctx context.Context) (Device, error) {
	c.mu.Lock()
	if c.minted != nil {
		d := c.minted
		c.mu.Unlock()
		return d, nil
	}
	c.mu.Unlock()
	d, err := ConsoleDevice(c.platform.Devices, c.platform.UserAgent)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	c.minted = d
	c.mu.Unlock()
	return d, nil
}

// DeviceKey is this browser's key, minted the first time it is needed (device).
func (c *Console) DeviceKey(ctx context.Context) (Device, error) { return c.device(ctx) }

// ForgetMinted drops the key held in memory (another tab may have minted since).
func (c *Console) ForgetMinted() {
	c.mu.Lock()
	c.minted = nil
	c.mu.Unlock()
}

// openDoor is console-wiring.ts · createMachineDoor's open.
func (c *Console) openDoor(ctx context.Context, id string, explicit bool) DoorAnswer {
	if !IsMachineID(id) {
		return DoorAnswer{Kind: "refused", From: "page", Message: "That is not a machine."}
	}
	LandHandedCode(id, c.platform.Pending, c.Kept)
	if _, ok := c.Kept.Get(TokenKey(id)); ok {
		return DoorAnswer{Kind: "open"}
	}
	if c.Relay.DeviceSealed(id) {
		// A sandbox of the account: its sealed session lets this device in, no door asked (machine-road.ts).
		if c.Kept.Set(TokenKey(id), SealedRoadKey) != nil {
			return DoorAnswer{Kind: "refused", From: "page", Message: "This browser keeps nothing for this page, so it cannot hold a machine’s key. Private browsing does this."}
		}
		return DoorAnswer{Kind: "open"}
	}
	d, err := c.device(ctx)
	if err != nil {
		d = nil
	}
	entered := WithSealReason(EnterWithGrant(ctx, c.Relay.MachineHTTP(id), d, keepOnRegrant{KVGrants{c.Kept}}, id, c.platform.Now()), HoldsCode(c.Kept, id))
	switch entered.Kind {
	case "entered":
		if c.Session.Get().Status != StatusIn {
			return DoorAnswer{Kind: "refused", From: "page", Message: "Signed out."}
		}
		if c.Kept.Set(TokenKey(id), entered.Token) != nil {
			return DoorAnswer{Kind: "refused", From: "page", Message: "This browser keeps nothing for this page, so it cannot hold a machine’s key. Private browsing does this."}
		}
		return DoorAnswer{Kind: "open"}
	case "needs-proof":
		return DoorAnswer{Kind: "needs-proof"}
	case "no-device":
		return DoorAnswer{Kind: "refused", From: "page", Message: "This browser has no key for Cookrew. Sign out and in again."}
	case "refused":
		return DoorAnswer{Kind: "refused", From: "machine", Message: entered.Message}
	}
	return DoorAnswer{Kind: "refused", From: "page", Message: entered.Message}
}

// OnScope is told the machine entered ("" when none): the app makes or drops that machine's view.
func (c *Console) OnScope(fn func(machineID string)) {
	c.mu.Lock()
	c.onScope = fn
	in := c.inScope
	c.mu.Unlock()
	if fn != nil && in != "" {
		fn(in)
	}
}

func (c *Console) enterScope(id string) {
	c.mu.Lock()
	c.inScope = id
	fn := c.onScope
	c.mu.Unlock()
	if fn != nil {
		fn(id)
	}
}

// Pending is this tab's storage (a pairing's handed code waits there, handed.go).
func (c *Console) Pending() KV { return c.platform.Pending }

// MachineToken is the key this browser holds for a machine.
func (c *Console) MachineToken(id string) string {
	t, _ := c.Kept.Get(TokenKey(id))
	return t
}

// keptForSomebody writes a pass only while somebody is signed in.
type keptForSomebody struct {
	GrantStore
	signedIn func() bool
}

func (k keptForSomebody) Write(g Grant) {
	if k.signedIn() {
		k.GrantStore.Write(g)
	}
}

// keepOnRegrant: one machine turning the pass away does not clear it for the others.
type keepOnRegrant struct{ GrantStore }

func (keepOnRegrant) Clear() {}

// Visit sends the browser to a page of the auth host (Account & security).
func (c *Console) Visit(url string) {
	if c.platform.Navigate != nil {
		c.platform.Navigate(url)
	}
}

// Ctx is a context for work the page starts on its own (a renewal on waking).
func (c *Console) Ctx() context.Context { return context.Background() }
