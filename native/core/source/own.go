package source

import (
	"net/http"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// THIS MACHINE, THROUGH THE DOOR EVERY OTHER DEVICE USES (main/owner-door.ts; owner
// 2026-12-25: 「本机访问另一台机器，本机访问本机，本机访问沙箱……这些的体验都要完全一致」).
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
//	owner -> daemon   send   machine-own:fetch [ask, nonce]   ask: {url, method, headers, body}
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

// OwnTransport is this machine's own HTTP API through main's own door, as an http.RoundTripper.
type OwnTransport struct{ Owner *Owner }

func (t OwnTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return t.Owner.doorTrip(req, OwnScheme, "machine-own:fetch")
}

// OwnDoor is the own door as a transport (the desktop's: main over the owner link).
func (o *Owner) OwnDoor() http.RoundTripper { return OwnTransport{o} }

// ownMachine is this machine as every other device reads it, on the own door: no token (the
// link is the owner), no seat (the window's workspace is the machine's own focus), and no cap
// of the road's but the door's.
func ownMachine(o *Owner) *Remote {
	client := api.NewConsole(nil)
	client.HTTP = &http.Client{Transport: OwnTransport{o}}
	client.Enter(api.Scope{Base: OwnBase})
	return &Remote{API: client, BodyMax: GuestBodyMax}
}
