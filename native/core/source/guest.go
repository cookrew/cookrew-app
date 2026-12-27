package source

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// ANOTHER MACHINE OF THE ACCOUNT, DRAWN IN THIS WINDOW (shared/machine-guest.ts,
// main/machine-guest.ts · answerGuestFetch). The renderer loads that machine's
// app as a guest page at cookrew-machine://<id>/, whose `/api/m/<id>/…` main
// carries down the account's relay with the account session added there. This
// window draws the guest itself (a whole app on a Remote source, as the console
// draws a machine) and asks the same door for the same calls over the owner
// link: the session never comes here, the machine's key does (as main writes it
// into the guest's page), and every check of the door holds.
//
//	owner -> daemon   invoke machine-guest:boot [machine]      -> {ok, key}
//	                  send   machine-guest:fetch [ask, nonce]  ask: {url, method, headers, body}
//	daemon -> owner   $port:open [id, "machine-guest:port", {nonce}]
//	                  $port:message [id, {t:head|chunk|end|error}]
//	owner -> daemon   $port:close [id]                         the call's abort

// GuestScheme is the guest's origin scheme (shared/machine-guest.ts · MACHINE_GUEST_SCHEME).
const GuestScheme = "cookrew-machine"

// GuestBase is a machine's address for an api.Client on the guest's door: the relay's path form on the guest's origin.
func GuestBase(machineID string) string {
	id := strings.ToLower(machineID)
	return GuestScheme + "://" + id + "/api/m/" + id
}

// ErrGuestUnknown is the door not knowing the machine (no machine id).
var ErrGuestUnknown = errors.New("source: not a machine of the account")

// GuestBoot is what main would write into the guest's page: the key this desktop
// holds for that machine, "" when it holds none yet (or the lock is on).
func (o *Owner) GuestBoot(ctx context.Context, machineID string) (string, error) {
	raw, err := o.Link.Invoke(ctx, "machine-guest:boot", machineID)
	if err != nil {
		return "", err
	}
	m, _ := raw.(map[string]any)
	if ok, _ := m["ok"].(bool); !ok {
		return "", ErrGuestUnknown
	}
	key, _ := m["key"].(string)
	return key, nil
}

// GuestTransport is the guest's calls through main's door, as an http.RoundTripper.
type GuestTransport struct{ Owner *Owner }

// GuestBodyMax is what the door takes as a request's body (machine-guest.ts · GUEST_ASK_BODY_MAX).
const GuestBodyMax = 8 << 20

// ErrGuestCall is the door saying the call failed before an answer (its {t:error}).
var ErrGuestCall = errors.New("source: the guest's call failed")

func (g GuestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return g.Owner.doorTrip(req, GuestScheme, "machine-guest:fetch", GuestBodyMax)
}

// ViaOf names the direct line the calls to a guest's address ride now, "" through the relay (viaOf).
func (g GuestTransport) ViaOf(u string) string {
	at, err := url.Parse(u)
	if err != nil || at.Scheme != GuestScheme || g.Owner.PeerVia == nil {
		return ""
	}
	return g.Owner.PeerVia(at.Host)
}

// doorTrip is one call through one of main's doors (the guest's, a room's, this machine's
// own): the ask sent on channel with a nonce, its answer on the port main opens for it.
// bodyMax is the most the door takes as a request's body.
func (o *Owner) doorTrip(req *http.Request, scheme, channel string, bodyMax int) (*http.Response, error) {
	if req.URL.Scheme != scheme {
		return nil, fmt.Errorf("source: %s is not on the %s door", req.URL.Scheme, scheme)
	}
	var body []byte
	if req.Body != nil {
		b, err := io.ReadAll(io.LimitReader(req.Body, int64(bodyMax)+1))
		req.Body.Close()
		if err != nil {
			return nil, err
		}
		if len(b) > bodyMax {
			return nil, errors.New("source: the request is too large for the door")
		}
		body = b
	}
	headers := map[string]string{}
	for k, v := range req.Header {
		if len(v) > 0 {
			headers[strings.ToLower(k)] = v[0]
		}
	}
	ask := map[string]any{"url": req.URL.String(), "method": req.Method, "headers": headers}
	if len(body) > 0 {
		ask["body"] = body
	}

	answer := &guestBody{}
	answer.cond = sync.NewCond(&answer.mu)
	head := make(chan *http.Response, 1)
	failed := make(chan error, 1)
	var once sync.Once
	settle := func(r *http.Response, err error) {
		once.Do(func() {
			if err != nil {
				failed <- err
			} else {
				head <- r
			}
		})
	}
	line := o.openPort(CastHandlers{
		OnMessage: func(m map[string]any) {
			switch m["t"] {
			case "head":
				status, _ := m["status"].(float64)
				h := http.Header{}
				if rows, ok := m["headers"].([]any); ok {
					for _, row := range rows {
						if kv, ok := row.([]any); ok && len(kv) == 2 {
							k, _ := kv[0].(string)
							v, _ := kv[1].(string)
							h.Add(k, v)
						}
					}
				}
				text, _ := m["statusText"].(string)
				settle(&http.Response{
					Status: fmt.Sprintf("%d %s", int(status), text), StatusCode: int(status),
					Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
					Header: h, Body: answer, ContentLength: -1, Request: req,
				}, nil)
			case "chunk":
				if b, ok := m["data"].([]byte); ok {
					answer.put(b)
				}
			case "end":
				answer.finish(io.EOF)
			case "error":
				settle(nil, ErrGuestCall)
				answer.finish(ErrGuestCall)
			}
		},
		OnClose: func() {
			settle(nil, ErrGuestCall)
			answer.finish(io.ErrUnexpectedEOF)
		},
	}, func(n string) error { return o.Link.Send(channel, ask, n) })
	answer.line = line

	// The caller letting go (its context) is the call's abort: the port is closed, main cuts it.
	stop := context.AfterFunc(req.Context(), func() {
		settle(nil, req.Context().Err())
		answer.finish(req.Context().Err())
		line.Close()
	})
	answer.stop = stop
	select {
	case r := <-head:
		return r, nil
	case err := <-failed:
		stop()
		line.Close()
		return nil, err
	}
}

// guestBody is an answer's body as its chunks come: the link's reader never
// waits on it (main's other traffic shares the line), so it is queued here.
type guestBody struct {
	mu     sync.Mutex
	cond   *sync.Cond
	chunks [][]byte
	err    error
	line   CastLine
	stop   func() bool
}

func (b *guestBody) put(p []byte) {
	b.mu.Lock()
	if b.err == nil {
		b.chunks = append(b.chunks, p)
	}
	b.mu.Unlock()
	b.cond.Broadcast()
}

func (b *guestBody) finish(err error) {
	b.mu.Lock()
	if b.err == nil {
		b.err = err
	}
	b.mu.Unlock()
	b.cond.Broadcast()
}

func (b *guestBody) Read(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for len(b.chunks) == 0 && b.err == nil {
		b.cond.Wait()
	}
	if len(b.chunks) == 0 {
		return 0, b.err
	}
	n := copy(p, b.chunks[0])
	if n == len(b.chunks[0]) {
		b.chunks = b.chunks[1:]
	} else {
		b.chunks[0] = b.chunks[0][n:]
	}
	return n, nil
}

// Close lets go of the answer before its end: the port closes and main stops carrying it.
func (b *guestBody) Close() error {
	b.mu.Lock()
	done := b.err != nil
	if !done {
		b.err = io.ErrClosedPipe
	}
	b.chunks = nil
	b.mu.Unlock()
	b.cond.Broadcast()
	if b.stop != nil {
		b.stop()
	}
	if !done && b.line != nil {
		b.line.Close()
	}
	return nil
}

// GuestDoor is the guest's door as a transport (the desktop's: main over the owner link).
func (o *Owner) GuestDoor() http.RoundTripper { return GuestTransport{o} }

// GuestMachine is another machine of the account as a source, on a client that rides the
// guest's door: made here, so what the door carries at most is said with it.
func GuestMachine(client *api.Client) *Remote {
	return &Remote{API: client, BodyMax: GuestBodyMax}
}

// ANOTHER ACCOUNT'S ROOM, DRAWN IN THIS WINDOW (main/room/room-guest-door.ts;
// owner 2026-12-10: a member sees the room as the owner's app draws it). The
// window stands a whole app up for the room's workspace on a Remote source whose
// calls go through main's room door: main adds this member's guest pass and
// device proof and carries only the member's routes (shared/room-guest-routes.ts).
//
//	owner -> daemon   send   room-guest:fetch [ask, nonce]  ask: {url, method, headers, body}
//	daemon -> owner   $port:open [id, "room-guest:port", {nonce}], then as the guest's door

// RoomScheme is the room door's scheme (room-guest-door.ts · ROOM_GUEST_SCHEME).
const RoomScheme = "cookrew-room"

// RoomBase is a room's address for an api.Client on the room's door: its routes follow it.
func RoomBase(owner, deviceID string) string {
	return RoomScheme + "://" + strings.ToLower(deviceID) + "/@" + owner
}

// RoomTransport is the room's calls through main's room door, as an http.RoundTripper.
type RoomTransport struct{ Owner *Owner }

func (t RoomTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return t.Owner.doorTrip(req, RoomScheme, "room-guest:fetch", GuestBodyMax)
}

// RoomDoor is the room's door as a transport (the desktop's: main over the owner link).
func (o *Owner) RoomDoor() http.RoundTripper { return RoomTransport{o} }

// RoomMember is a room member's source on client, whichever door the client rides (the
// console's relay as a guest, the desktop's room door). A member's streams name no route
// schema: the room's guest routes take no such query and answer 404 to one
// (shared/room-guest-routes.ts · MEMBER_VIEW_ROUTES), which ends a stream for good. Set
// here, where the member's source is made, so no door can stand a room without it.
func RoomMember(client *api.Client) *Remote {
	client.NoRouteSchema = true
	return &Remote{API: client, RoomLoose: true}
}
