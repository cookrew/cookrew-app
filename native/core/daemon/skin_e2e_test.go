//go:build !js

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// A skin picked on a real, isolated cookrewd (M14), from both ends: the
// desktop's skin:set over the owner link, and the phone's POST /api/skin with
// this daemon's own pairing token. Each pick is held and read back on the
// other end, the phone hears every change on its stream, and a value that is
// not a skin is refused.
//
// The owner window is told too: index.ts sends skin:changed to
// BrowserWindow.getAllWindows(), which cookrewd's electron-shim.ts answers
// with the owner window, so the desktop wears a phone's pick as it is made
// (it once answered [], and the desktop only saw it on its next read).
func TestRealCookrewdSkin(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crs-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	const port = 18647
	opts, err := Isolated(base, repo, port)
	if err != nil {
		t.Fatal(err)
	}
	opts.Runtime = CheckoutRuntime(repo)
	var logs bytes.Buffer
	opts.Stdout, opts.Stderr = &logs, &logs
	owner := source.NewOwner()
	opts.OnEvent = owner.Dispatch
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		d.Stop()
		select {
		case <-d.Exited():
		case <-time.After(10 * time.Second):
			d.cmd.Process.Kill()
			t.Error("cookrewd did not exit when the leash dropped")
		}
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	owner.Link = d.Link
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}

	// The phone, with the daemon's own pairing token, once its server answers.
	raw, err := os.ReadFile(filepath.Join(base, "home", ".cookrew", "pairing-token"))
	if err != nil {
		t.Fatal(err)
	}
	token := string(bytes.TrimSpace(raw))
	c := api.NewConsole(func() string { return token })
	c.Enter(api.Scope{Base: "http://127.0.0.1:" + itoa(port)})
	phone := &source.Remote{API: c}
	for {
		probe, stop := context.WithTimeout(ctx, 2*time.Second)
		_, err := phone.Skin(probe)
		stop()
		var refused *api.HTTPError
		if err == nil || errors.As(err, &refused) {
			break
		}
		if ctx.Err() != nil {
			t.Fatalf("phone server never answered: %v", err)
		}
		time.Sleep(200 * time.Millisecond)
	}
	told := make(chan string, 16)
	// The desktop: the owner link's events, and the native app's store on them.
	desk := make(chan string, 16)
	go owner.Follow(ctx, func(ch source.Change) {
		if ch.Kind == source.SkinChanged {
			var s string
			json.Unmarshal(ch.Payload, &s)
			desk <- s
		}
	})
	store := &app.Store{}
	updates := make(chan func(), 64)
	store.Run(ctx, owner, func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	})
	go phone.Follow(ctx, func(ch source.Change) {
		if ch.Kind == source.SkinChanged {
			var s string
			json.Unmarshal(ch.Payload, &s)
			told <- s
		}
	})
	heard := func(want string) {
		t.Helper()
		for {
			select {
			case got := <-told:
				if got == want {
					return
				}
			case <-time.After(15 * time.Second):
				t.Fatalf("the phone's stream never said %q", want)
			}
		}
	}
	// A fresh Mac wears the default; the stream says so on opening.
	if skin, err := owner.Skin(ctx); err != nil || skin != "ink" {
		t.Fatalf("first skin: %q %v", skin, err)
	}
	heard("ink")

	// The desktop picks: held, read back on both ends, and the phone hears it.
	held, err := owner.PickSkin(ctx, "poi")
	if err != nil || held != "poi" {
		t.Fatalf("skin:set poi: %q %v", held, err)
	}
	heard("poi")
	if skin, _ := phone.Skin(ctx); skin != "poi" {
		t.Fatalf("the phone reads after the desktop's pick: %q", skin)
	}
	// Not a skin: refused, and the Mac keeps what it has.
	if held, err := owner.PickSkin(ctx, "İnk"); err != nil || held != "" {
		t.Fatalf("skin:set İnk: %q %v", held, err)
	}
	if skin, _ := owner.Skin(ctx); skin != "poi" {
		t.Fatalf("after a refusal: %q", skin)
	}

	// The desktop's store has read its own pick before the phone picks: what changes it now
	// is the event alone.
	for deadline := time.After(15 * time.Second); store.Skin != "poi"; {
		select {
		case fn := <-updates:
			fn()
		case <-deadline:
			t.Fatalf("the desktop's store wears %q, not its own poi", store.Skin)
		}
	}
	// The phone picks: held, heard, and the desktop reads it.
	if held, err := phone.PickSkin(ctx, "riso"); err != nil || held != "riso" {
		t.Fatalf("POST /api/skin riso: %q %v", held, err)
	}
	heard("riso")
	// The desktop is told as it happens, before it reads anything.
	for deadline := time.After(15 * time.Second); ; {
		select {
		case got := <-desk:
			if got != "riso" {
				continue
			}
		case <-deadline:
			t.Fatal("the desktop was never told the phone's pick (skin:changed)")
		}
		break
	}
	for deadline := time.After(15 * time.Second); store.Skin != "riso"; {
		select {
		case fn := <-updates:
			fn()
		case <-deadline:
			t.Fatalf("the desktop's store wears %q, not the phone's riso", store.Skin)
		}
	}
	if skin, _ := owner.Skin(ctx); skin != "riso" {
		t.Fatalf("the desktop after the phone's pick: %q", skin)
	}
	// Refused for the phone as for the desktop: held "", and nothing thrown.
	if held, err := phone.PickSkin(ctx, "中文"); held != "" || err != nil {
		t.Fatalf("the phone's non-skin was held, or thrown: %q %v", held, err)
	}
	if skin, _ := phone.Skin(ctx); skin != "riso" {
		t.Fatalf("after the phone's refusal: %q", skin)
	}
}
