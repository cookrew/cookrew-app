package app

import (
	"context"
	"encoding/json"
	"image"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/ownerlink"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// P1's surfaces against the renderer (parity/ref-p1.mjs shoots them from the
// reference fixture at 1180×760, ×1, light, with ?scene=<name>). The desktop's
// bridge answers from parity/ref-fixture/account-scenes.json on both sides.
//
//	go test ./app -run P1Parity -v

// p1Scene is one scene of account-scenes.json, its "$ago:<ms>" strings dated.
func p1Scene(t *testing.T, name string) map[string]json.RawMessage {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", "account-scenes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var all map[string]json.RawMessage
	if err := json.Unmarshal(b, &all); err != nil {
		t.Fatal(err)
	}
	var scene map[string]any
	if err := json.Unmarshal(all[name], &scene); err != nil {
		t.Fatalf("scene %s: %v", name, err)
	}
	now := time.Now().UnixMilli()
	var date func(v any) any
	date = func(v any) any {
		switch v := v.(type) {
		case string:
			if ms, ok := strings.CutPrefix(v, "$ago:"); ok {
				n, _ := strconv.ParseInt(ms, 10, 64)
				return now - n
			}
		case []any:
			for i := range v {
				v[i] = date(v[i])
			}
		case map[string]any:
			for k := range v {
				v[k] = date(v[k])
			}
		}
		return v
	}
	out := map[string]json.RawMessage{}
	for k, v := range scene {
		out[k], _ = json.Marshal(date(v))
	}
	return out
}

type p1Harness struct {
	t       *testing.T
	s       *Store
	updates chan func()
	mu      sync.Mutex
	calls   []string
}

// newP1Store is the demo cast at a stop, with an owner link whose daemon
// answers from the scene (a channel it does not carry answers null).
// p1SceneChannel is the channel a scene answers a route by, for the operations the window
// asks through its own door where the reference's bridge asked a channel.
var p1SceneChannel = map[string]string{
	"GET /api/machine/launch":      "launch-settings:status",
	"GET /api/machine/launch/live": "launch-settings:live",
}

func newP1Store(t *testing.T, scene string, stop Stop) *p1Harness {
	t.Helper()
	answers := p1Scene(t, scene)
	h := &p1Harness{t: t, updates: make(chan func(), 256)}
	f := &accountFixture{handle: func(channel string, args []json.RawMessage) any {
		h.mu.Lock()
		h.calls = append(h.calls, channel)
		h.mu.Unlock()
		if v, ok := answers[channel]; ok {
			return v
		}
		// A scene is what the reference's bridge answered, by channel; the window asks the
		// same of its machine's routes now (core/source/shared.go).
		if v, ok := answers[p1SceneChannel[channel]]; ok {
			return v
		}
		return nil
	}}
	client, server := net.Pipe()
	t.Cleanup(func() { client.Close(); server.Close() })
	owner := source.NewOwner()
	owner.Link = ownerlink.New(client, owner.Dispatch)
	go f.serve(server)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)

	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: stop, src: owner, ctx: ctx, update: func(fn func()) {
		select {
		case h.updates <- fn:
		case <-ctx.Done():
		}
	}}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	var canvas Workspace
	json.Unmarshal(fx.Canvas, &canvas)
	s.Workspace = &canvas
	s.List = WorkspaceList{ActiveID: "demo-ws", Workspaces: []WorkspaceMeta{
		{ID: "demo-ws", Name: "Release Room", Icon: "🗂", Dir: "~"},
		{ID: "demo-ws-1796031256500-1", Name: "Docs Site", Icon: "🗂", Dir: "~/docs-site"},
	}}
	h.s = s
	return h
}

// settle runs the updates the reads send back until none has come for a while.
func (h *p1Harness) settle() {
	quiet := time.NewTimer(300 * time.Millisecond * testSlow)
	defer quiet.Stop()
	// Something that answers every frame (a ticking clause, a poll) would keep
	// the store from ever going quiet: the reads have landed well within this.
	deadline := time.After(4 * time.Second * testSlow)
	for {
		ui.Render(h.s.View, 1180, 760, 1)
		select {
		case fn := <-h.updates:
			fn()
			quiet.Reset(300 * time.Millisecond * testSlow)
		case <-quiet.C:
			return
		case <-deadline:
			h.mu.Lock()
			n := len(h.calls)
			tail := h.calls[max(0, n-6):]
			h.mu.Unlock()
			h.t.Logf("settle: still busy after 4s (%d bridge calls, last %v)", n, tail)
			return
		}
	}
}

type p1Shot struct {
	name      string
	crop      image.Rectangle // the surface this card ports; the canvas under it is the stops' own budget
	mean, off float64
}

// shoot compares the store's frame with parity/ref/p1-<name>.png inside crop.
func (h *p1Harness) shoot(sh p1Shot) {
	t := h.t
	t.Helper()
	h.settle()
	got := ui.Render(h.s.View, 1180, 760, 1)
	out := filepath.Join("..", "parity", "out")
	writePNG(t, filepath.Join(out, "p1-"+sh.name+".png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p1-"+sh.name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p1.mjs", sh.name, err)
	}
	sub := func(img image.Image) image.Image {
		return img.(interface {
			SubImage(image.Rectangle) image.Image
		}).SubImage(sh.crop)
	}
	mean, off, diff := compare(sub(got), sub(ref))
	writePNG(t, filepath.Join(out, "p1-"+sh.name+"-diff.png"), diff)
	t.Logf("%-20s %v mean |Δ| %.2f, %.1f%% off", sh.name, sh.crop, mean, off*100)
	if mean > sh.mean || off > sh.off {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/p1-%s-diff.png",
			sh.name, mean, sh.mean, off*100, sh.off*100, sh.name)
	}
}

// A provider identity nobody has claimed: HandleCard, its suggestion taken.
func TestP1ParityHandle(t *testing.T) {
	h := newP1Store(t, "handle", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openAccount()
	h.s.account.sheet.page = false
	h.settle()
	h.s.startProvider("github")
	h.settle()
	h.shoot(p1Shot{"handle", image.Rect(370, 215, 810, 545), 4.5, 0.06})
}

// A code from another device: FirstRunCard's join half, on the canvas.
func TestP1ParityAskJoin(t *testing.T) {
	h := newP1Store(t, "signed-out", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.account.asking = true
	h.shoot(p1Shot{"askjoin", image.Rect(14, 62, 454, 408), 4.5, 0.06})
}

// The code typed and offered: JoinCard, before it is spent.
func TestP1ParityJoin(t *testing.T) {
	h := newP1Store(t, "signed-out", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.account.join = &joinCard{code: normaliseJoinCode("7kq4 m2xb")}
	h.shoot(p1Shot{"join", image.Rect(14, 62, 454, 364), 4.5, 0.06})
}

// The browser trip out: BrowserPane's wait, in the account sheet.
func TestP1ParityOnPage(t *testing.T) {
	h := newP1Store(t, "signed-out", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openAccount()
	h.settle()
	h.s.account.sheet.onPage = "sign-in"
	h.shoot(p1Shot{"onpage", image.Rect(370, 283, 810, 477), 4.5, 0.06})
}

// The password was right and the account wants a second factor: the ladder in the resume card.
func TestP1ParityLadder(t *testing.T) {
	h := newP1Store(t, "ladder", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openAccount()
	h.settle()
	r := h.s.account.sheet.resume
	if r == nil {
		t.Fatal("no resume card")
	}
	r.page = false
	r.password = "a long enough password"
	h.settle()
	h.s.account.status.SessionExpired = true
	view := ui.NewTester(h.s.View, 1180, 760)
	view.Frame()
	if err := view.Click(lit("ResumeSession.tsx", "CARRY ON")); err != nil {
		t.Fatalf("carry on: %v; visible %q", err, view.Texts())
	}
	h.settle()
	h.shoot(p1Shot{"ladder", image.Rect(300, 160, 880, 600), 4.5, 0.06})
}

// ⋯ → Launch settings: this machine's launch choices.
func TestP1ParityLaunch(t *testing.T) {
	h := newP1Store(t, "launch", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openLaunchSettings()
	h.settle()
	h.shoot(p1Shot{"launch", image.Rect(350, 28, 830, 700), 4.5, 0.06})
}

// The registry demanding a new password: NewPasswordCard at the SECURITY card's head.
func TestP1ParityMustChange(t *testing.T) {
	h := newP1Store(t, "mustchange", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openAccountTab(tabSecurity)
	h.settle()
	h.shoot(p1Shot{"mustchange", image.Rect(300, 145, 880, 425), 4.5, 0.06})
}

// A new machine with no password yet: the card that asks for one, over everything.
func TestP1ParitySetPassword(t *testing.T) {
	h := newP1Store(t, "setpass", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.shoot(p1Shot{"setpass", image.Rect(370, 220, 810, 540), 4.5, 0.06})
}

// A session that ended: the rose card under the tabs, over the profile pane.
func TestP1ParityResume(t *testing.T) {
	h := newP1Store(t, "expired", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openAccount()
	h.settle()
	h.shoot(p1Shot{"resume", image.Rect(300, 215, 880, 545), 4.5, 0.06})
}

// The forms behind the browser page, and the register pane beside them.
func TestP1ParitySignInPanes(t *testing.T) {
	for _, tc := range []struct {
		state string
		sh    p1Shot
	}{
		{"signin", p1Shot{"signin", image.Rect(370, 135, 810, 625), 4.5, 0.06}},
		{"register", p1Shot{"register", image.Rect(370, 90, 810, 680), 4.5, 0.06}},
	} {
		t.Run(tc.sh.name, func(t *testing.T) {
			h := newP1Store(t, "signed-out", StopWorkspaces)
			h.s.refreshAccount()
			h.settle()
			h.s.openAccount()
			// A registry with no sign-in page: the sheet falls back to its forms.
			h.s.account.sheet.page = false
			h.s.account.sheet.state = tc.state
			h.settle()
			h.shoot(tc.sh)
		})
	}
}

// The authenticator sheet, over the SECURITY tab it was opened from.
func TestP1ParityTotp(t *testing.T) {
	h := newP1Store(t, "signed-in", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openAccountTab(tabSecurity)
	h.settle()
	h.s.account.sheet.sec = &securityCard{totp: &totpSheet{}}
	h.shoot(p1Shot{"totp", image.Rect(370, 260, 800, 500), 4.5, 0.06})
}

// The authenticator sheet once enrolment answers: QrCode and the secret.
func TestP1ParityTotpQR(t *testing.T) {
	h := newP1Store(t, "totpqr", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openAccountTab(tabSecurity)
	h.settle()
	sec := h.s.securityFor(&h.s.account.sheet.sec)
	h.s.openTotp(sec)
	h.shoot(p1Shot{"totpqr", image.Rect(370, 142, 810, 618), 4.5, 0.06})
}

// An account just created here: AccountSurface's own security sheet, reached the
// real way — the account sheet's page, intent create, landing signed in.
func TestP1ParityCreated(t *testing.T) {
	h := newP1Store(t, "created", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openAccount()
	h.settle()
	h.s.startPage("create")
	h.settle()
	if h.s.account.security == nil || h.s.account.status.Username == "" {
		t.Fatalf("no security sheet after the page landed: %+v", h.s.account.status)
	}
	h.shoot(p1Shot{"created", image.Rect(370, 131, 810, 629), 4.5, 0.06})
}

// Locked: the lock covers the window, sheets and all.
func TestP1ParityLock(t *testing.T) {
	h := newP1Store(t, "locked", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	// Who is waiting is a second read (approvals), after the status: wait for it.
	h.until("the waiting device's name", func() bool { l := h.s.account.lock; return l != nil && len(l.names) > 0 })
	h.shoot(p1Shot{"lock", image.Rect(400, 190, 780, 570), 4.5, 0.06})
}

// Signed out: the avatar opens the account sheet on its sign-in side.
func TestP1ParityAccountSheet(t *testing.T) {
	h := newP1Store(t, "signed-out", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openAccount()
	h.shoot(p1Shot{"account", image.Rect(370, 225, 810, 535), 4.5, 0.06})
}

// The signed-in account: the profile sheet on each of its tabs.
func TestP1ParityProfile(t *testing.T) {
	for _, tc := range []struct {
		tab string
		sh  p1Shot
	}{
		{tabProfile, p1Shot{"profile", image.Rect(300, 262, 880, 500), 4.5, 0.06}},
		{tabDevices, p1Shot{"profile-devices", image.Rect(300, 226, 880, 534), 4.5, 0.06}},
		{tabRequests, p1Shot{"profile-requests", image.Rect(300, 208, 880, 552), 4.5, 0.06}},
		{tabWorkspaces, p1Shot{"profile-workspaces", image.Rect(300, 240, 880, 520), 4.5, 0.06}},
		{tabSeats, p1Shot{"profile-seats", image.Rect(300, 270, 880, 490), 4.5, 0.06}},
		{tabSecurity, p1Shot{"profile-security", image.Rect(300, 120, 880, 640), 4.5, 0.06}},
		// The other tabs are being brought to their budgets one at a time; each entry
		// joins this table when it measures under its budget (never by widening it).
	} {
		t.Run(tc.sh.name, func(t *testing.T) {
			h := newP1Store(t, "signed-in", StopWorkspaces)
			h.s.refreshAccount()
			h.settle()
			h.s.openAccountTab(tc.tab)
			h.shoot(tc.sh)
		})
	}
}
