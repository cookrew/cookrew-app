//go:build !js

package app

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/daemon"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// guestDaemon launches the repository's cookrewd, isolated, with env added; its owner and base dir.
func guestDaemon(t *testing.T, repo string, port int, env []string, seed func(home string)) (*source.Owner, string) {
	t.Helper()
	base, err := os.MkdirTemp("/tmp", "crn-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(base) })
	opts, err := daemon.Isolated(base, repo, port)
	if err != nil {
		t.Fatal(err)
	}
	if seed != nil {
		home := filepath.Join(base, "home")
		os.MkdirAll(filepath.Join(home, ".cookrew"), 0o700)
		seed(home)
	}
	opts.Env = append(opts.Env, env...)
	opts.Runtime = filepath.Join(repo, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
	var logs bytes.Buffer
	opts.Stdout, opts.Stderr = &logs, &logs
	owner := source.NewOwner()
	opts.OnEvent = owner.Dispatch
	d, err := daemon.Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		d.Stop()
		select {
		case <-d.Exited():
		case <-time.After(10 * time.Second):
			t.Error("cookrewd did not exit when the leash dropped")
		}
		if t.Failed() {
			t.Logf("cookrewd :%d log:\n%s", port, logs.String())
		}
	})
	owner.Link = d.Link
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	return owner, base
}

func writeJSONFile(t *testing.T, file string, v any) {
	t.Helper()
	b, _ := json.MarshalIndent(v, "", "  ")
	if err := os.WriteFile(file, b, 0o600); err != nil {
		t.Fatal(err)
	}
}

// TestRealCookrewdGuestMachine: another machine of the account opened inside
// this window, end to end. Two isolated cookrewds: the FAR machine, whose
// phone API is the machine the relay reaches, and this desktop's, signed in
// to a local cookrew.dev (consoletest: its registry and relay) and holding the
// far machine's key. The desktop's window asks main's guest door over the owner
// link (machine-guest:boot, machine-guest:fetch), main carries each call down
// the relay with the account's session (account-v2.ts · relayed), and the
// guest's app draws the far machine's workspace.
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./app -run RealCookrewdGuest -v
func TestRealCookrewdGuestMachine(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../..")
	ctx, cancel := context.WithTimeout(context.Background(), 120*testSlow*time.Second)
	defer cancel()

	// THE FAR MACHINE: a workspace of its own, and its phone API answering.
	const farPort = 18675
	far, farBase := guestDaemon(t, repo, farPort, nil, nil)
	dir := filepath.Join(farBase, "far-shelf")
	os.Mkdir(dir, 0o700)
	if _, err := far.Link.Invoke(ctx, "workspace:create", "Far Shelf", dir); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(farBase, "home", ".cookrew", "pairing-token"))
	if err != nil {
		t.Fatal(err)
	}
	key := string(bytes.TrimSpace(raw))
	probe := api.NewConsole(func() string { return key })
	probe.Enter(api.Scope{Base: "http://127.0.0.1:" + strconv.Itoa(farPort)})
	for {
		p, stop := context.WithTimeout(ctx, 2*time.Second)
		_, err := probe.Bytes(p, "/api/workspaces")
		stop()
		var refused *api.HTTPError
		if err == nil || errors.As(err, &refused) {
			break
		}
		if ctx.Err() != nil {
			t.Fatalf("the far machine's phone API never answered: %v", err)
		}
		time.Sleep(200 * time.Millisecond)
	}

	// THE ACCOUNT: a local cookrew.dev, its relay reaching the far machine, and this desktop's session.
	const farID = "7a1c2e3d-4b5f-4c6a-8d7e-9f0a1b2c3d4e"
	reg := consoletest.NewRegistry(t)
	session := "guest-e2e-session"
	exp := time.Now().Add(7 * 24 * time.Hour).UnixMilli()
	reg.Mu.Lock()
	reg.Macs[farID] = "http://127.0.0.1:" + strconv.Itoa(farPort)
	reg.Sessions[session] = consoletest.SessionRow{Username: "drej", DeviceID: "dev-guest-e2e", Exp: exp}
	reg.Mu.Unlock()

	// THIS DESKTOP: signed in (account.json, a session the registry knows, no lock to ask),
	// and holding the far machine's key (machine-keys.json), as main keeps both.
	priv, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	b64 := func(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }
	pub := map[string]string{"kty": "EC", "crv": "P-256", "x": b64(priv.X.FillBytes(make([]byte, 32))), "y": b64(priv.Y.FillBytes(make([]byte, 32)))}
	private := map[string]string{"kty": "EC", "crv": "P-256", "x": pub["x"], "y": pub["y"], "d": b64(priv.D.FillBytes(make([]byte, 32)))}
	near, _ := guestDaemon(t, repo, 18679, []string{"COOKREW_REGISTRY=" + reg.URL()}, func(home string) {
		writeJSONFile(t, filepath.Join(home, ".cookrew", "account.json"), map[string]any{
			"username": "drej", "deviceId": "dev-guest-e2e", "kind": "desktop", "name": "Guest E2E Mac",
			"privateKeyJwk": private, "publicKeyJwk": pub, "registry": reg.URL(),
			"session": map[string]any{"token": session, "exp": exp}, "unlock": nil, "fromTerminal": true,
			"lockAfterMs": 0, "claimedAt": time.Now().UnixMilli(), "workspacesReachable": false,
		})
		writeJSONFile(t, filepath.Join(home, ".cookrew", "machine-keys.json"), map[string]any{
			farID: map[string]any{"name": "Far Box", "token": key, "at": time.Now().UnixMilli()},
		})
	})

	// The door's boot: the key main would write into the guest's page.
	got, err := near.GuestBoot(ctx, farID)
	if err != nil || got != key {
		t.Fatalf("machine-guest:boot: %q %v (want the far machine's key)", got, err)
	}
	if _, err := near.GuestBoot(ctx, "not-a-machine"); !errors.Is(err, source.ErrGuestUnknown) {
		t.Fatalf("a non-machine's boot: %v", err)
	}

	// One call through the door: the far machine's list, by way of the relay.
	client := api.NewConsole(func() string { return key })
	client.HTTP = &http.Client{Transport: near.GuestDoor()}
	client.Enter(api.Scope{Base: source.GuestBase(farID)})
	var list struct {
		Workspaces []struct{ Name string } `json:"workspaces"`
	}
	if err := client.Get(ctx, "/api/workspaces", &list); err != nil {
		t.Fatalf("through the door: %v", err)
	}
	names := []string{}
	for _, w := range list.Workspaces {
		names = append(names, w.Name)
	}
	if !strings.Contains(strings.Join(names, ","), "Far Shelf") {
		t.Fatalf("the far machine's workspaces: %v", names)
	}
	reg.Mu.Lock()
	relayed := strings.Join(reg.Relayed, " ")
	reg.Mu.Unlock()
	t.Logf("the far machine's workspaces through the door: %v; the relay carried: %s", names, relayed)
	if !strings.Contains(relayed, "api/workspaces") {
		t.Fatalf("the call did not go down the relay: %q", relayed)
	}
	// Another machine on the same door is refused there, not carried.
	other := api.NewConsole(func() string { return key })
	other.HTTP = &http.Client{Transport: near.GuestDoor()}
	other.Enter(api.Scope{Base: "cookrew-machine://" + farID + "/api/m/1a2b3c4d-1234-4abc-9def-0123456789ab"})
	var refused *api.HTTPError
	if err := other.Get(ctx, "/api/workspaces", nil); !errors.As(err, &refused) || refused.Status != http.StatusForbidden {
		t.Fatalf("another machine through this one's door: %v", err)
	}

	// THE WINDOW: inside the far machine, its app drawn here from the far machine's state.
	updates := make(chan func(), 512)
	s := &Store{Machines: []Machine{{ID: "here", Name: "Guest E2E Mac", Local: true, Online: true}, {ID: farID, Name: "Far Box", Online: true}}}
	s.Run(ctx, near, func(fn func()) { updates <- fn })
	view := ui.NewTester(s.View, 1180, 760)
	wait := func(what string, ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(50 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("waiting for %s: %q", what, view.Texts())
			}
			view.Frame()
		}
	}
	s.enterMachine(farID)
	wait("the far machine's app", func() bool { return s.p6.guest != nil && s.p6.guest.state == "open" })
	wait("its workspace, drawn", func() bool { return view.HasText("Far Shelf") })
	t.Logf("inside Far Box, its app shows %q", view.Texts())
	if in := s.p7Inside; in == nil || in.device != "Far Box" {
		t.Fatalf("the title line inside it: %+v", in)
	}
	// Out by its own devices stop: the window's devices stop again.
	s.p6.guest.st.goStop(StopDevices)
	view.Frame()
	if s.p6.guest != nil || s.stop != StopDevices {
		t.Fatalf("still inside, or not on the devices stop")
	}
}
