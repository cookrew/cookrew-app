package console

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A MEMBER OF ANOTHER ACCOUNT'S ROOM, FROM THIS PAGE (shared/room-guest-client.ts,
// owner 2026-12-10: an invited member sees the room as the owner's app draws it).
// Each call into the room's sandbox goes down the relay as any machine call does
// (Relay: the account session in its own header, the one address), and carries
//
//	authorization: Bearer <guest pass>      POST /v2/guest-pass with this page's
//	                                        session, kept here, renewed at 8 min
//	x-cookrew-guest-proof: <ms>.<jwk>.<sig> this device's key signing
//	                                        "cookrew-guest/1 <METHOD> /<route> <ms>"
//
// The pass lives in memory only. A room that answers 401 gets one new pass and
// one more try; a second 401 is the answer (the owner took this person off).

// GuestProofHeader is shared/room-guest-routes.ts · GUEST_PROOF_HEADER.
const GuestProofHeader = "x-cookrew-guest-proof"

// GuestPassRefresh is room-guest-client.ts · PASS_REFRESH_MS; a pass is never used in its last minute.
const (
	GuestPassRefresh = 8 * time.Minute
	guestPassMargin  = time.Minute
	guestBodyMax     = 4 << 20
)

// GuestProofMessage is shared/room.ts · guestProofMessage.
func GuestProofMessage(method, path string, at int64) string {
	return "cookrew-guest/1 " + strings.ToUpper(method) + " " + path + " " + strconv.FormatInt(at, 10)
}

// ErrNoGuestPass is a pass the registry would not mint (signed out, not a member, too many asks).
var ErrNoGuestPass = errors.New("console: no guest pass for this room")

// GuestRoom is one room this page is a member of: its sandbox and whose it is.
type GuestRoom struct {
	Owner    string
	DeviceID string
}

// GuestRelay carries one room's calls: the relay underneath, the pass and the proof added here.
type GuestRelay struct {
	Room     GuestRoom
	Relay    *Relay
	Registry Registry
	// Session is this page's session, renewed when near its end ("" when signed out).
	Session func(ctx context.Context) string
	Device  func(ctx context.Context) (Device, error)
	Now     func() time.Time

	mu     sync.Mutex
	pass   string
	exp    time.Time
	at     time.Time
	lastMs int64
}

func (g *GuestRelay) now() time.Time {
	if g.Now != nil {
		return g.Now()
	}
	return time.Now()
}

// heldPass is the pass to send: the one held while young enough, else a new one.
func (g *GuestRelay) heldPass(ctx context.Context, fresh bool) (string, error) {
	g.mu.Lock()
	now := g.now()
	if !fresh && g.pass != "" && now.Sub(g.at) < GuestPassRefresh && g.exp.Sub(now) > guestPassMargin {
		pass := g.pass
		g.mu.Unlock()
		return pass, nil
	}
	g.mu.Unlock()
	session := g.Session(ctx)
	if session == "" {
		return "", ErrNoGuestPass
	}
	answer := g.Registry(ctx, http.MethodPost, "/v2/guest-pass", map[string]string{"owner": g.Room.Owner, "deviceId": g.Room.DeviceID},
		map[string]string{"authorization": "Bearer " + session})
	var minted struct {
		Pass string  `json:"pass"`
		Exp  float64 `json:"exp"`
	}
	if (answer.Status != 200 && answer.Status != 201) || json.Unmarshal(answer.Body, &minted) != nil || minted.Pass == "" {
		g.mu.Lock()
		g.pass = ""
		g.mu.Unlock()
		return "", ErrNoGuestPass
	}
	g.mu.Lock()
	g.pass, g.exp, g.at = minted.Pass, time.UnixMilli(int64(minted.Exp)), g.now()
	g.mu.Unlock()
	return minted.Pass, nil
}

// proof is the header for one request: a new moment each time (the room spends each line once).
func (g *GuestRelay) proof(ctx context.Context, method, route string) (string, error) {
	d, err := g.Device(ctx)
	if err != nil || d == nil {
		return "", ErrNoGuestPass
	}
	g.mu.Lock()
	at := max(g.now().UnixMilli(), g.lastMs+1)
	g.lastMs = at
	g.mu.Unlock()
	sig, err := d.Sign([]byte(GuestProofMessage(method, "/"+route, at)))
	if err != nil {
		return "", err
	}
	jwk := d.Payload().JWK
	public, _ := json.Marshal(struct {
		Kty string `json:"kty"`
		Crv string `json:"crv"`
		X   string `json:"x"`
		Y   string `json:"y"`
	}{jwk["kty"], jwk["crv"], jwk["x"], jwk["y"]})
	b64 := base64.RawURLEncoding.EncodeToString
	return strconv.FormatInt(at, 10) + "." + b64(public) + "." + b64(sig), nil
}

// RoundTrip is one call into the room: the route the request names under the
// room's relay base, signed, down the relay; a 401 once more with a new pass.
func (g *GuestRelay) RoundTrip(req *http.Request) (*http.Response, error) {
	machine, route, ok := g.Relay.machineOf(req.URL.String())
	if !ok || machine != strings.ToLower(g.Room.DeviceID) {
		return nil, errors.New("console: not this room's sandbox: " + req.URL.Path)
	}
	var body []byte
	if req.Body != nil {
		b, err := io.ReadAll(io.LimitReader(req.Body, guestBodyMax+1))
		req.Body.Close()
		if err != nil {
			return nil, err
		}
		if len(b) > guestBodyMax {
			return nil, errors.New("console: a room's request is too large")
		}
		body = b
	}
	send := func(fresh bool) (*http.Response, error) {
		pass, err := g.heldPass(req.Context(), fresh)
		if err != nil {
			return nil, err
		}
		signed, err := g.proof(req.Context(), req.Method, route)
		if err != nil {
			return nil, err
		}
		out := req.Clone(req.Context())
		out.Header.Set("Authorization", "Bearer "+pass)
		out.Header.Set(GuestProofHeader, signed)
		if body != nil {
			out.Body = io.NopCloser(bytes.NewReader(body))
			out.ContentLength = int64(len(body))
		}
		return g.Relay.RoundTrip(out)
	}
	res, err := send(false)
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		return res, err
	}
	// The relay turning the session away is not the room's no: it is said as it is.
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	res.Body.Close()
	var said struct {
		Error any `json:"error"`
	}
	if json.Unmarshal(raw, &said) == nil && said.Error == RelayUnauth {
		res.Body = io.NopCloser(bytes.NewReader(raw))
		return res, nil
	}
	return send(true)
}

// Base is the room's sandbox on the relay, for an api.Client's scope.
func (g *GuestRelay) Base() string { return g.Relay.Base(g.Room.DeviceID) }
