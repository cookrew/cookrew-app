package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/ownerlink"
)

// THIS MACHINE, THROUGH THE DOOR EVERY OTHER DEVICE USES (main/owner-door.ts; owner
// 2026-12-25: every machine is to be one experience from every device).
//
// A phone, the console and another machine of the account all drive a machine through one
// surface, its HTTP API, with one implementation here: Remote. The desktop's own window drove
// its own machine through a second one, a channel per operation, written a second time on
// Owner: 151 operations existed twice, and a change to one side was a change the other missed.
//
// The own door is the first surface for the desktop's own machine too. Main answers a request
// handed over the owner link with the very handler its listeners run, in process: no port and
// no token, since the owner link is a pipe nothing else reaches.
//
//	owner -> daemon   invoke machine-own:ready []              -> true, once its handlers stand
//	                  send   machine-own:fetch [ask, nonce]   ask: {url, method, headers, body}
//	daemon -> owner   $port:open [id, "machine-own:port", {nonce}], then as the guest's door
//
// An operation is served through it by naming its interface in Shared (shared.go) and taking
// its channel's method off Owner: from then on it has one implementation for every door.

// OwnScheme is the own door's scheme (owner-door.ts · OWNER_DOOR_SCHEME), and OwnBase this
// machine's address on it for an api.Client: its routes follow it.
const (
	OwnScheme = "cookrew-own"
	OwnBase   = OwnScheme + "://this"
)

// OwnBodyMax is the most the own door takes as a request's body (owner-door.ts ·
// OWNER_DOOR_BODY_MAX): no relay stands on this road, only one line of the owner link, where the
// bytes cross as base64 (ownerlink.MaxLine). What a channel carried, an attachment saved from
// the window, still fits.
const OwnBodyMax = 44 << 20

// OwnTransport is this machine's own HTTP API through main's own door, as an http.RoundTripper.
type OwnTransport struct{ Owner *Owner }

func (t OwnTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if err := t.Owner.ownReady(req.Context()); err != nil {
		return nil, err
	}
	return t.Owner.doorTrip(req, OwnScheme, "machine-own:fetch", OwnBodyMax)
}

// ErrNoLink is a call through the own door on an Owner with no link to a daemon.
var ErrNoLink = errors.New("source: no owner link")

// ownReady waits until main has the door. The window can open before cookrewd has registered
// its handlers (Owner.Workspace waits the same way): a request sent before then would be
// dropped without a word, where a channel says "no handler". So the door is asked first,
// once, and what was asked early is answered as soon as the daemon is up.
func (o *Owner) ownReady(ctx context.Context) error {
	if o.Link == nil {
		return ErrNoLink
	}
	if o.ownUp.Load() {
		return nil
	}
	for {
		_, err := o.Link.Invoke(ctx, "machine-own:ready")
		if err == nil {
			o.ownUp.Store(true)
			return nil
		}
		var refused *ownerlink.RemoteError
		if !errors.As(err, &refused) || !strings.HasPrefix(refused.Message, "no handler for ") {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// OwnDoor is the own door as a transport (the desktop's: main over the owner link).
func (o *Owner) OwnDoor() http.RoundTripper { return OwnTransport{o} }

// ownMachine is this machine as every other device reads it, on the own door: no token (the
// link is the owner), no seat (the window's workspace is the machine's own focus), and no cap
// of the road's but the door's.
func ownMachine(o *Owner) *Remote {
	client := api.NewConsole(nil)
	client.HTTP = &http.Client{Transport: OwnTransport{o}}
	// A refusal reads in the window as it did by its channel: the machine's words, no status after them.
	client.PlainRefusals = true
	client.Enter(api.Scope{Base: OwnBase})
	return &Remote{API: client, BodyMax: OwnBodyMax}
}

// ErrNotOwners is what a room's member is told of the owner's settings: they are not theirs.
var ErrNotOwners = errors.New("These are the machine’s owner’s.")

// ErrOlderMachine is a machine whose Cookrew has none of the owner's routes yet
// (main/owner-routes.ts): before them, these were its own window's alone.
var ErrOlderMachine = errors.New("Update Cookrew on that machine to use this from here.")

// owned asks one of the owner's routes (/api/machine/…: what was the machine's own window's
// alone) and answers its body as it came. A machine that has no such route says so in a
// sentence, not as "not found".
func (r *Remote) owned(ctx context.Context, method, path string, in any) (json.RawMessage, error) {
	if r.RoomLoose {
		return nil, ErrNotOwners // a room's member is not its owner: nothing is asked
	}
	var out json.RawMessage
	err := r.API.Do(ctx, method, "/api/machine"+path, in, &out)
	var wire *api.HTTPError
	if errors.As(err, &wire) && wire.Status == http.StatusNotFound {
		return nil, ErrOlderMachine
	}
	return out, err
}

// ownedAnswer is owned, read as a T (nil for a null answer).
func ownedAnswer[T any](r *Remote, ctx context.Context, method, path string, in any) (*T, error) {
	raw, err := r.owned(ctx, method, path, in)
	if err != nil {
		return nil, err
	}
	var value *T
	err = json.Unmarshal(raw, &value)
	return value, err
}
