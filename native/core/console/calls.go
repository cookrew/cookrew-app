package console

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
)

// ANOTHER MACHINE'S READS, FROM THE CONSOLE (relay-machine-call.ts): at the
// machine's own address on the relay, with the key this browser holds for it
// (its door entered with the pass when none is held), each read asked again
// with the tag of its last answer so an unchanged machine says 304.

// Block is what stood in the way of a machine (MachineBlock).
type Block struct {
	// Kind: needs-proof, no-device, refused, page, offline.
	Kind    string
	Message string
}

const (
	jsonMax = 4 << 20
	heldMax = 64
)

// Calls reads the account's machines.
type Calls struct {
	Relay *Relay
	Kept  KV
	// Enter is the machine's door, entered with the pass (EnterWithGrant through the relay).
	Enter func(ctx context.Context, machineID string) Entered
	// SignedIn says whether a key that arrives may be kept: an answer after a sign-out is kept for nobody.
	SignedIn func() bool
	// Land files a connect code a pairing handed over for the machine (LandHandedCode), before
	// any read: a device already holding a door key never enters again, so filing it only at
	// the door left a freshly paired phone reading a sealed-only Mac unsealed, refused.
	Land func(machineID string)

	mu       sync.Mutex
	blocks   map[string]Block
	held     map[string]heldAnswer
	order    []string
	entering map[string]*entry
}

type heldAnswer struct {
	tag    string
	status int
	body   json.RawMessage
}

type entry struct {
	done  chan struct{}
	token string
	left  bool // its asker ended it: the door has not answered
}

func blockOf(e Entered) Block {
	switch e.Kind {
	case "needs-proof", "no-device":
		return Block{Kind: e.Kind}
	case "refused":
		return Block{Kind: "refused", Message: e.Message}
	case "failed":
		return Block{Kind: "page", Message: e.Message}
	}
	return Block{Kind: "offline"}
}

func (c *Calls) init() {
	if c.blocks == nil {
		c.blocks, c.held, c.entering = map[string]Block{}, map[string]heldAnswer{}, map[string]*entry{}
	}
}

func (c *Calls) setBlock(id string, b *Block) {
	c.mu.Lock()
	c.init()
	if b == nil {
		delete(c.blocks, id)
	} else {
		c.blocks[id] = *b
	}
	c.mu.Unlock()
}

// askerLeft is whether a call failed because its asker ended it: that says nothing of the machine.
func askerLeft(ctx context.Context) bool { return errors.Is(ctx.Err(), context.Canceled) }

// enter is one entry at a time per machine; the others wait for its key. Where the one at the door left
// before it answered, the next that is still wanted goes there.
func (c *Calls) enter(ctx context.Context, id string) string {
	c.mu.Lock()
	c.init()
	for e := c.entering[id]; e != nil; e = c.entering[id] {
		c.mu.Unlock()
		<-e.done
		if !e.left || ctx.Err() != nil {
			return e.token
		}
		c.mu.Lock()
	}
	e := &entry{done: make(chan struct{})}
	c.entering[id] = e
	c.mu.Unlock()
	var entered Entered
	if c.Relay != nil && c.Relay.DeviceSealed(id) {
		// A sandbox lets this device in on its sealed session alone: no door, no pass (machine-road.ts).
		entered = Entered{Kind: "entered", Token: SealedRoadKey}
	} else {
		entered = c.Enter(ctx, id)
	}
	if entered.Kind == "entered" {
		if c.SignedIn == nil || c.SignedIn() {
			_ = c.Kept.Set(TokenKey(id), entered.Token)
		}
		e.token = entered.Token
	} else if e.left = askerLeft(ctx); !e.left {
		b := blockOf(entered)
		c.setBlock(id, &b)
	}
	c.mu.Lock()
	delete(c.entering, id)
	c.mu.Unlock()
	close(e.done)
	return e.token
}

// Answer is a machine's answer to one read.
type MachineAnswer struct {
	Status int
	Body   json.RawMessage
}

// Send asks one machine one thing. Status 0 is nothing (MachineAnswer NOTHING).
func (c *Calls) Send(ctx context.Context, id, method, route string, body []byte) MachineAnswer {
	id = strings.ToLower(id)
	if !IsMachineID(id) {
		return MachineAnswer{}
	}
	if c.Land != nil {
		c.Land(id)
	}
	token, ok := c.Kept.Get(TokenKey(id))
	if !ok {
		if token = c.enter(ctx, id); token == "" {
			return MachineAnswer{}
		}
	}
	heldKey := func(bearer string) string {
		if method == "GET" {
			return bearer + "\n" + id + "\n" + route
		}
		return ""
	}
	var vouched *heldAnswer
	go_ := func(bearer string, whole bool) (*http.Response, error) {
		mine := heldKey(bearer)
		vouched = nil
		if mine != "" && !whole {
			c.mu.Lock()
			c.init()
			if h, ok := c.held[mine]; ok {
				vouched = &h
			}
			c.mu.Unlock()
		}
		asked := route
		if vouched != nil {
			sep := "?"
			if strings.Contains(route, "?") {
				sep = "&"
			}
			asked = route + sep + "etag=" + url.QueryEscape(vouched.tag)
		}
		var reader io.Reader
		if body != nil {
			reader = strings.NewReader(string(body))
		}
		req, err := http.NewRequestWithContext(ctx, method, c.Relay.Base(id)+"/"+asked, reader)
		if err != nil {
			return nil, err
		}
		req.Header.Set("authorization", "Bearer "+bearer)
		if body != nil {
			req.Header.Set("content-type", "application/json")
		}
		return c.Relay.RoundTrip(req)
	}
	offline := func() MachineAnswer {
		if askerLeft(ctx) {
			return MachineAnswer{}
		}
		c.setBlock(id, &Block{Kind: "offline"})
		return MachineAnswer{}
	}
	res, err := go_(token, false)
	if err != nil {
		return offline()
	}
	raw, _ := io.ReadAll(io.LimitReader(res.Body, jsonMax+1))
	res.Body.Close()
	// The relay itself says 401 `unauthenticated` when the account session has ended: no machine forgot anything.
	if res.StatusCode == 401 && relaySaid(raw, RelayUnauth) {
		if c.Relay.Refused != nil {
			c.Relay.Refused()
		}
		return MachineAnswer{}
	}
	if res.StatusCode == 401 {
		// That machine no longer takes this browser's key: its door is asked again, once.
		c.Kept.Remove(TokenKey(id))
		if token = c.enter(ctx, id); token == "" {
			return MachineAnswer{}
		}
		if res, err = go_(token, false); err != nil {
			return offline()
		}
		raw, _ = io.ReadAll(io.LimitReader(res.Body, jsonMax+1))
		res.Body.Close()
	}
	if res.StatusCode == 503 && relaySaid(raw, RelayNoLink) {
		return offline()
	}
	/**
	 * A READ REFUSED SEALED-ONLY (owner 12-08: every Mac takes only sealed connections). A
	 * machine let this device in by its door, then turned down the read itself, unsealed — a
	 * pass from before the Mac went sealed-only, or a door that does not check. The tile
	 * said "reading" for ever; it says what to do instead: pair, or try again with a code held.
	 */
	if res.StatusCode == 403 {
		if e := refusalOf(Answer{Status: 403, Body: raw}, ""); e.Kind == "failed" {
			b := blockOf(WithSealReason(e, HoldsCode(c.Kept, id)))
			c.setBlock(id, &b)
			return MachineAnswer{Status: 403, Body: raw}
		}
	}
	c.setBlock(id, nil)
	mine := heldKey(token)
	if res.StatusCode == 304 {
		if mine == "" || vouched == nil {
			if res, err = go_(token, true); err != nil {
				return offline()
			}
			raw, _ = io.ReadAll(io.LimitReader(res.Body, jsonMax+1))
			res.Body.Close()
			if res.StatusCode == 304 {
				return MachineAnswer{}
			}
		} else {
			c.mu.Lock()
			c.touch(mine)
			c.mu.Unlock()
			return MachineAnswer{vouched.status, vouched.body}
		}
	}
	answer := MachineAnswer{Status: res.StatusCode}
	if len(raw) <= jsonMax && json.Valid(raw) {
		answer.Body = raw
	}
	tag := res.Header.Get("etag")
	if mine != "" {
		c.mu.Lock()
		c.init()
		delete(c.held, mine)
		c.drop(mine)
		// Only an answer that came whole: a part held under its tag would be every later answer of a machine at rest.
		if res.StatusCode == 200 && tag != "" && answer.Body != nil {
			c.held[mine] = heldAnswer{tag, answer.Status, answer.Body}
			c.order = append(c.order, mine)
			for len(c.order) > heldMax {
				delete(c.held, c.order[0])
				c.order = c.order[1:]
			}
		}
		c.mu.Unlock()
	}
	return answer
}

func (c *Calls) drop(key string) {
	for i, k := range c.order {
		if k == key {
			c.order = append(c.order[:i], c.order[i+1:]...)
			return
		}
	}
}

func (c *Calls) touch(key string) {
	c.drop(key)
	c.order = append(c.order, key)
}

func (c *Calls) read(ctx context.Context, id, route string) json.RawMessage {
	a := c.Send(ctx, id, "GET", route, nil)
	if a.Status != 200 || len(a.Body) == 0 {
		return nil
	}
	return a.Body
}

// FleetOf is a machine's own fleet summary, or nil.
func (c *Calls) FleetOf(ctx context.Context, id string) json.RawMessage {
	return c.read(ctx, id, "api/fleet")
}

// GaugesOf is a machine's load, or nil.
func (c *Calls) GaugesOf(ctx context.Context, id string) json.RawMessage {
	return c.read(ctx, id, "api/fleet/gauges")
}

// Why is what stood in the way of a machine, once asked; nil before, or once it answered.
func (c *Calls) Why(id string) *Block {
	c.mu.Lock()
	defer c.mu.Unlock()
	if b, ok := c.blocks[strings.ToLower(id)]; ok {
		return &b
	}
	return nil
}

// Forget drops what was read and why (signed out).
func (c *Calls) Forget() {
	c.mu.Lock()
	c.blocks, c.held, c.order = map[string]Block{}, map[string]heldAnswer{}, nil
	c.mu.Unlock()
}
