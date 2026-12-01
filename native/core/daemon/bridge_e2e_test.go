//go:build !js

package daemon

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// The console's cast line against a real cookrewd's socket bridge
// (mobile-api.ts · /api/socket-bridge). An isolated daemon has no browser
// engine (COOKREW_INTERACTIVE_BROWSER=0), so no frame can flow; what is
// checked is the wire: the dial is accepted as the route reads it, the line
// ends once when the Mac cannot open the cast (and the view keeps the still),
// and the Mac's refusals of an unknown session are read as the line's end.
func TestBridgeAgainstRealCookrewd(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crb-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	const port = 18679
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
		}
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	owner.Link = d.Link
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}

	// This daemon's own pairing token (pairing-token.ts), in its isolated HOME: a paired phone's credential.
	raw, err := os.ReadFile(filepath.Join(base, "home", ".cookrew", "pairing-token"))
	if err != nil {
		t.Fatal(err)
	}
	token := string(bytes.TrimSpace(raw))
	c := api.NewConsole(func() string { return token })
	c.Enter(api.Scope{Base: "http://127.0.0.1:" + itoa(port)})
	// The phone server comes up with the daemon; wait for it to answer.
	var lastErr error
	for {
		probe, stop := context.WithTimeout(ctx, 2*time.Second)
		_, err := c.Bytes(probe, "/api/workspace")
		stop()
		var refused *api.HTTPError
		if err == nil || errors.As(err, &refused) {
			break // it answers, whatever it says
		}
		lastErr = err
		if ctx.Err() != nil {
			t.Fatalf("phone server never answered: %v", lastErr)
		}
		time.Sleep(200 * time.Millisecond)
	}

	// A cast the Mac cannot open: the line ends once, without opening.
	closed := make(chan struct{}, 2)
	opened := make(chan struct{}, 1)
	line := (&source.Remote{API: c}).OpenCast("no-such-browser", source.CastHandlers{
		OnOpen:  func() { opened <- struct{}{} },
		OnClose: func() { closed <- struct{}{} },
	})
	select {
	case <-closed:
	case <-opened:
		t.Fatal("a cast with no browser opened")
	case <-time.After(20 * time.Second):
		t.Fatal("the line did not end")
	}
	line.Close()
	select {
	case <-closed:
		t.Fatal("told of the end twice")
	case <-time.After(300 * time.Millisecond):
	}

	// The route's refusals, as the line reads them.
	var he *api.HTTPError
	err = c.Do(ctx, http.MethodPost, "/api/socket-bridge/00000000-0000-4000-8000-000000000000", map[string]any{"a": 0}, nil)
	if !errors.As(err, &he) || he.Status != 404 {
		t.Fatalf("unknown session POST: %v", err)
	}
	err = c.Stream(ctx, "/api/socket-bridge?resume=00000000-0000-4000-8000-000000000000&after=0", nil, nil)
	if !errors.As(err, &he) || he.Status != 404 {
		t.Fatalf("unknown session resume: %v", err)
	}
	err = c.Stream(ctx, "/api/socket-bridge?path=%2Fapi%2Fworkspace&v=2", nil, nil)
	if !errors.As(err, &he) || he.Status != 400 {
		t.Fatalf("a path that is not a cast: %v", err)
	}
}

func itoa(n int) string {
	b := []byte{}
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}
