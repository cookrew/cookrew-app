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

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// A skin picked on a real, isolated cookrewd (M14), from both ends: the
// desktop's skin:set over the owner link, and the phone's POST /api/skin with
// this daemon's own pairing token. Each pick is held and read back on the
// other end, the phone hears every change on its stream, and a value that is
// not a skin is refused.
//
// The owner window is not told: index.ts sends skin:changed to
// BrowserWindow.getAllWindows(), which cookrewd's electron-shim.ts answers
// with [] — so a desktop hears a phone's pick only when it next reads the
// skin. Its own pick it wears first (skin-sync.ts · chooseSkin), as here.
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
	opts.Runtime = filepath.Join(repo, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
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
	held, err := owner.PickSkin(ctx, "sakura")
	if err != nil || held != "sakura" {
		t.Fatalf("skin:set sakura: %q %v", held, err)
	}
	heard("sakura")
	if skin, _ := phone.Skin(ctx); skin != "sakura" {
		t.Fatalf("the phone reads after the desktop's pick: %q", skin)
	}
	// Not a skin: refused, and the Mac keeps what it has.
	if held, err := owner.PickSkin(ctx, "İnk"); err != nil || held != "" {
		t.Fatalf("skin:set İnk: %q %v", held, err)
	}
	if skin, _ := owner.Skin(ctx); skin != "sakura" {
		t.Fatalf("after a refusal: %q", skin)
	}

	// The phone picks: held, heard, and the desktop reads it.
	if held, err := phone.PickSkin(ctx, "riso"); err != nil || held != "riso" {
		t.Fatalf("POST /api/skin riso: %q %v", held, err)
	}
	heard("riso")
	if skin, _ := owner.Skin(ctx); skin != "riso" {
		t.Fatalf("the desktop after the phone's pick: %q", skin)
	}
	if _, err := phone.PickSkin(ctx, "中文"); err == nil {
		t.Fatal("the phone's non-skin was held")
	}
	if skin, _ := phone.Skin(ctx); skin != "riso" {
		t.Fatalf("after the phone's refusal: %q", skin)
	}
}
