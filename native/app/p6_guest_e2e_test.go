//go:build !js

package app

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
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
	"github.com/cookrew/cookrew-app/native/core/seal2"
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
	opts.Runtime = daemon.CheckoutRuntime(repo)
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

func guestAccount(t *testing.T, registry, name, session string, exp int64) (string, map[string]any) {
	t.Helper()
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	b64 := base64.RawURLEncoding.EncodeToString
	jwk := map[string]string{"kty": "OKP", "crv": "Ed25519", "x": b64(public)}
	id, err := seal2.DeviceIDOf(jwk)
	if err != nil {
		t.Fatal(err)
	}
	return id, map[string]any{
		"username": "drej", "deviceId": id, "kind": "desktop", "name": name,
		"privateKeyJwk": map[string]string{"kty": jwk["kty"], "crv": jwk["crv"], "x": jwk["x"], "d": b64(private.Seed())},
		"publicKeyJwk":  jwk, "registry": registry,
		"session": map[string]any{"token": session, "exp": exp}, "unlock": nil, "fromTerminal": true,
		"lockAfterMs": 0, "claimedAt": time.Now().UnixMilli(), "workspacesReachable": false,
	}
}

// TestRealCookrewdGuestMachine: another machine of the account opened inside
// this window, end to end. Two isolated cookrewds: the FAR machine, whose
// phone API is the machine the relay reaches, and this desktop's, signed in
// to a local cookrew.dev (consoletest: its registry and relay) and holding the
// far machine's key. The desktop's window asks main's guest door over the owner
// link (machine-guest:boot, machine-guest:fetch), main carries each call sealed
// over the account relay, and the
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

	const farPort = 18675
	reg := consoletest.NewRegistry(t)
	exp := time.Now().Add(7 * 24 * time.Hour).UnixMilli()
	farID, farAccount := guestAccount(t, reg.URL(), "Far Box", "guest-e2e-far", exp)
	nearID, nearAccount := guestAccount(t, reg.URL(), "Guest E2E Mac", "guest-e2e-near", exp)
	reg.Mu.Lock()
	reg.Macs[farID] = "http://127.0.0.1:" + strconv.Itoa(farPort)
	reg.Sessions["guest-e2e-far"] = consoletest.SessionRow{Username: "drej", DeviceID: farID, Exp: exp}
	reg.Sessions["guest-e2e-near"] = consoletest.SessionRow{Username: "drej", DeviceID: nearID, Exp: exp}
	reg.Desktops = []map[string]any{{"id": farID, "name": "Far Box", "online": true}, {"id": nearID, "name": "Guest E2E Mac", "online": true}}
	reg.Mu.Unlock()

	secret := make([]byte, 24)
	if _, err := rand.Read(secret); err != nil {
		t.Fatal(err)
	}
	key := base64.RawURLEncoding.EncodeToString(secret)
	digest := sha256.Sum256([]byte(key))
	at := time.Now().UnixMilli()
	env := []string{"COOKREW_REGISTRY=" + reg.URL()}
	far, farBase := guestDaemon(t, repo, farPort, env, func(home string) {
		writeJSONFile(t, filepath.Join(home, ".cookrew", "account.json"), farAccount)
		writeJSONFile(t, filepath.Join(home, ".cookrew", "admitted-devices.json"), map[string]any{"devices": []map[string]any{{
			"deviceId": nearID, "via": "machine", "admittedAt": at, "lastSeenAt": at, "tokenHash": hex.EncodeToString(digest[:]),
		}}})
	})
	dir := filepath.Join(farBase, "far-shelf")
	os.Mkdir(dir, 0o700)
	if _, err := far.Link.Invoke(ctx, "workspace:create", "Far Shelf", dir); err != nil {
		t.Fatal(err)
	}
	// Wait for the far daemon's companion listener, which starts after the owner link.
	for {
		probe, stop := context.WithTimeout(ctx, 2*time.Second)
		req, err := http.NewRequestWithContext(probe, http.MethodGet, "http://127.0.0.1:"+strconv.Itoa(farPort)+"/api/workspaces", nil)
		if err != nil {
			stop()
			t.Fatal(err)
		}
		res, err := http.DefaultClient.Do(req)
		stop()
		if err == nil {
			res.Body.Close()
			break
		}
		if ctx.Err() != nil {
			t.Fatalf("the far machine's phone API never answered: %v", err)
		}
		time.Sleep(200 * time.Millisecond)
	}

	near, _ := guestDaemon(t, repo, 18679, env, func(home string) {
		writeJSONFile(t, filepath.Join(home, ".cookrew", "account.json"), nearAccount)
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
	if !strings.Contains(relayed, "~seal/hello") || !strings.Contains(relayed, "~seal/up") || strings.Contains(relayed, "api/workspaces") {
		t.Fatalf("the workspace call did not stay inside the seal: %q", relayed)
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
