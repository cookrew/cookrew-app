package app

import (
	"context"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A Mac for the remote desk's flows: the use:* answers, a door that really
// opens a sealed password, and a grant exchange that really seals its code.
// Everything the test reads back is behind mu.

type deskSource struct {
	*accountSource
	away bool

	dmu       sync.Mutex
	status    map[string]any // the screen card's t:"status"
	list      map[string]any // use:sources
	access    map[string]any // use:remote-access
	controlOK bool           // what use:remote-control answers
	refusal   map[string]any // its state when it refuses
	host      map[string]any
	calls     []string // every desk call, in order
	switched  []bool
	// the door
	macKey    *ecdh.PrivateKey
	opens     int // begins answered
	beginAt   int
	rotateAt  int // rotate the key when opens reaches it (0: never)
	challenge string
	password  string
	sent      []map[string]any // what each sealed send opened to
	unlocked  bool
	// the grant
	grantMac  *ecdh.PrivateKey
	commit    string
	phoneKey  string
	phoneNonc string
	allowed   bool
	code      string
	pending   []grantPending
	decided   []string
}

func newDeskSource(t *testing.T, away bool) *deskSource {
	mac, _ := ecdh.X25519().GenerateKey(rand.Reader)
	gm, _ := ecdh.X25519().GenerateKey(rand.Reader)
	return &deskSource{accountSource: &accountSource{fx: loadFixture(t)}, away: away, macKey: mac, challenge: "ch-1", password: "hunter2 中", grantMac: gm,
		code: "Q29va3Jld0Nvbm5lY3RDb2RlRm9yVGhpc0Jyb3dzZXI"}
}

func (d *deskSource) note(call string) {
	d.dmu.Lock()
	d.calls = append(d.calls, call)
	d.dmu.Unlock()
}

func (d *deskSource) saw(call string) bool {
	d.dmu.Lock()
	defer d.dmu.Unlock()
	for _, c := range d.calls {
		if c == call {
			return true
		}
	}
	return false
}

func rawOf(v any) (json.RawMessage, error) { return json.Marshal(v) }

// OpenCast is the fake's cast, plus the card's status.
func (d *deskSource) OpenCast(id string, h source.CastHandlers) source.CastLine {
	line := d.accountSource.OpenCast(id, h)
	d.dmu.Lock()
	st := d.status
	d.dmu.Unlock()
	if st != nil {
		go func() {
			time.Sleep(20 * time.Millisecond)
			m := map[string]any{"t": "status"}
			for k, v := range st {
				m[k] = v
			}
			h.OnMessage(m)
		}()
	}
	return line
}

func (d *deskSource) Away() bool { return d.away }

func (d *deskSource) UseSources(context.Context) (json.RawMessage, error) {
	d.note("sources")
	d.dmu.Lock()
	defer d.dmu.Unlock()
	return rawOf(d.list)
}

func (d *deskSource) OpenUseSource(_ context.Context, pick map[string]any) (json.RawMessage, error) {
	b, _ := json.Marshal(pick)
	d.note("open " + string(b))
	return rawOf(map[string]any{"ok": true, "card": map[string]any{"id": "use-card", "name": "Window", "url": "cookrew-use://x"}})
}

func (d *deskSource) DeskAccess(context.Context) (json.RawMessage, error) {
	d.note("access")
	d.dmu.Lock()
	defer d.dmu.Unlock()
	return rawOf(d.access)
}

func (d *deskSource) RemoteCardControl(_ context.Context, card string, on bool) (json.RawMessage, error) {
	if on {
		d.note("take " + card)
	} else {
		d.note("give " + card)
	}
	d.dmu.Lock()
	defer d.dmu.Unlock()
	if d.controlOK {
		return rawOf(map[string]any{"ok": true})
	}
	return rawOf(map[string]any{"ok": false, "error": "refused", "state": d.refusal})
}

func (d *deskSource) DeskSettings(_ context.Context, pane string) (json.RawMessage, error) {
	d.note("settings " + pane)
	return rawOf(map[string]any{"ok": true})
}
func (d *deskSource) DeskRestart(context.Context) (json.RawMessage, error) {
	d.note("restart")
	return rawOf(map[string]any{"ok": true})
}
func (d *deskSource) DeskWake(context.Context) (json.RawMessage, error) {
	d.note("wake")
	return rawOf(map[string]any{"ok": true})
}

// HostDesk
func (d *deskSource) RemoteHost(context.Context) (json.RawMessage, error) {
	d.dmu.Lock()
	defer d.dmu.Unlock()
	return rawOf(d.host)
}
func (d *deskSource) StopRemote(context.Context) (json.RawMessage, error) {
	d.note("stop")
	return rawOf(map[string]any{"ok": true})
}

// RemoteControl (the machine switch; the first run's rows read it too)
func (d *deskSource) RemoteAccess(context.Context) (*source.RemoteAccess, error) {
	d.dmu.Lock()
	defer d.dmu.Unlock()
	if d.access == nil {
		return nil, nil
	}
	b, _ := json.Marshal(d.access)
	var a source.RemoteAccess
	if err := json.Unmarshal(b, &a); err != nil {
		return nil, nil // a state the type cannot hold: the menu reads nothing, as the renderer's accessOf
	}
	return &a, nil
}
func (d *deskSource) SetRemoteSwitch(_ context.Context, on bool) error {
	d.dmu.Lock()
	d.switched = append(d.switched, on)
	d.dmu.Unlock()
	return nil
}
func (d *deskSource) OpenScreenSettings(context.Context, string) error { return nil }
func (d *deskSource) RemoteRestart(context.Context) error              { return nil }

// ---- the door, as the Mac opens it (main/remote-unlock.ts)

func (d *deskSource) UnlockBegin(context.Context) (json.RawMessage, error) {
	d.note("begin")
	d.dmu.Lock()
	defer d.dmu.Unlock()
	if d.beginAt == 0 {
		d.beginAt = d.opens
	}
	if d.unlocked {
		return rawOf(map[string]any{"ok": false, "error": "not locked", "outcome": "not-locked"})
	}
	d.opens++
	if d.rotateAt > 0 && d.opens >= d.rotateAt+d.beginAt {
		d.macKey, _ = ecdh.X25519().GenerateKey(rand.Reader)
	}
	return rawOf(map[string]any{"ok": true, "key": spkiOf(d.macKey.PublicKey()), "challenge": d.challenge})
}

func (d *deskSource) Unlock(_ context.Context, sealed string) (json.RawMessage, error) {
	d.note("unlock")
	mine, box, _ := strings.Cut(sealed, ".")
	pub, err := x25519Of(decodeBase64Url(mine))
	if err != nil {
		return nil, err
	}
	shared, _ := d.macKey.ECDH(pub)
	key, _ := hkdf.Key(sha256.New, shared, []byte{}, "cookrew-relay/1 body "+unlockInfo, 32)
	plain, err := gcmOf(key).Open(nil, zeroIV, decodeBase64Url(box), nil)
	if err != nil {
		return rawOf(map[string]any{"ok": false, "error": "That did not open.", "outcome": "refused"})
	}
	var msg map[string]any
	json.Unmarshal(plain, &msg)
	d.dmu.Lock()
	defer d.dmu.Unlock()
	d.sent = append(d.sent, msg)
	if msg["c"] != d.challenge || msg["p"] != d.password {
		return rawOf(map[string]any{"ok": false, "error": "Wrong password.", "outcome": "wrong"})
	}
	d.unlocked = true
	return rawOf(map[string]any{"ok": true, "outcome": "unlocked"})
}

// ---- the grant, as the Mac runs it (main/unlock-grant.ts)

const macNonce = "bWFjTm9uY2VtYWNOb25jZW1hY05vbmNlbWFjTm9uY2U"

func (d *deskSource) grantRecord() grantRecord {
	return grantRecord{ID: "g1", MacKey: spkiOf(d.grantMac.PublicKey()), MacNonce: macNonce, UnlockKey: spkiOf(d.macKey.PublicKey()), PhoneKey: d.phoneKey, PhoneNonce: d.phoneNonc}
}

func (d *deskSource) GrantAsk(_ context.Context, commit string) (json.RawMessage, error) {
	d.note("grant ask")
	d.dmu.Lock()
	defer d.dmu.Unlock()
	d.commit = commit
	return rawOf(map[string]any{"ok": true, "id": "g1", "macKey": spkiOf(d.grantMac.PublicKey()), "macNonce": macNonce,
		"unlockKey": spkiOf(d.macKey.PublicKey()), "until": nowMs() + 60_000})
}

func (d *deskSource) GrantReveal(_ context.Context, id, key, nonce string) (json.RawMessage, error) {
	d.dmu.Lock()
	defer d.dmu.Unlock()
	if commitmentOf(key, nonce) != d.commit {
		return rawOf(map[string]any{"ok": false, "error": "That is not what was promised."})
	}
	d.phoneKey, d.phoneNonc = key, nonce
	return rawOf(map[string]any{"ok": true})
}

func (d *deskSource) GrantStatus(context.Context, string) (json.RawMessage, error) {
	d.dmu.Lock()
	defer d.dmu.Unlock()
	if !d.allowed {
		return rawOf(map[string]any{"ok": true, "state": "waiting"})
	}
	sealed, err := sealGrantCode(d.grantMac, d.phoneKey, grantDigest(d.grantRecord()), d.code)
	if err != nil {
		return nil, err
	}
	return rawOf(map[string]any{"ok": true, "state": "allowed", "sealed": sealed, "by": "Ana’s iPhone"})
}

// grantWords is what the Mac shows to compare.
func (d *deskSource) grantWords() []string {
	d.dmu.Lock()
	defer d.dmu.Unlock()
	return wordsOfGrant(grantDigest(d.grantRecord()))
}

// grantApprover: this page is trusted to approve (the Mac's own page, in the renderer).
func (d *deskSource) GrantPending(context.Context) (json.RawMessage, error) {
	d.dmu.Lock()
	defer d.dmu.Unlock()
	return rawOf(map[string]any{"ok": true, "pending": d.pending})
}

func (d *deskSource) GrantDecide(_ context.Context, id string, allow bool) (json.RawMessage, error) {
	d.dmu.Lock()
	defer d.dmu.Unlock()
	if allow {
		d.decided = append(d.decided, "allow "+id)
	} else {
		d.decided = append(d.decided, "deny "+id)
	}
	return rawOf(map[string]any{"ok": true})
}

// ---- running one

type deskRun struct {
	t       *testing.T
	s       *Store
	tt      *ui.Tester
	updates chan func()
	ctx     context.Context
}

func runDesk(t *testing.T, src source.Source) (*deskRun, context.CancelFunc) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	updates := make(chan func(), 256)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	return &deskRun{t: t, s: s, tt: ui.NewTester(s.View, 1180, 900), updates: updates, ctx: ctx}, cancel
}

func (r *deskRun) poll(what string, ready func() bool) {
	r.t.Helper()
	for {
		r.tt.Frame()
		if ready() {
			return
		}
		select {
		case fn := <-r.updates:
			fn()
		case <-time.After(15 * time.Millisecond):
		case <-r.ctx.Done():
			r.t.Fatalf("%s: %q", what, r.tt.Texts())
		}
	}
}

func (r *deskRun) click(label string) {
	r.t.Helper()
	r.poll("button "+label, func() bool { _, ok := r.tt.Find(label); return ok })
	if err := r.tt.Click(label); err != nil {
		r.t.Fatal(err)
	}
}

// settle runs the store's updates for a while, drawing each.
func (r *deskRun) settle(ms int) {
	for i := 0; i < ms/10; i++ {
		select {
		case fn := <-r.updates:
			fn()
		case <-time.After(10 * time.Millisecond):
		}
		r.tt.Frame()
	}
}
