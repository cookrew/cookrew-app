//go:build !js

package daemon

import (
	"bytes"
	"context"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The `cookrew` CLI's socket on a real, isolated cookrewd. Every agent's
// `cookrew` reaches the app through TMPDIR/cookrew-runtime/cookrew.sock
// (COOKREW_SOCKET in each pane, ~/.cookrew/socket outside one).
//
// This holds the contract on a light boot. What broke it on the owner's Mac
// (0.7.1 and 0.7.2, 2026-12-03: the pointer published, no socket, every
// `cookrew` command ENOENT) was a heavy boot holding the event loop past the
// claim's probe timeout; that case is tests/socket-claim.test.ts.
func TestRealCookrewdServesTheCLI(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crn-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	opts, err := Isolated(base, repo, 18771)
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
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	owner.Link = d.Link
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}

	// The daemon is up and answering its owner: the CLI socket is due now.
	pattern := filepath.Join(base, "tmp", "cookrew-runtime*", "cookrew.sock")
	sock := ""
	for deadline := time.Now().Add(15 * time.Second); sock == "" && time.Now().Before(deadline); {
		if found, _ := filepath.Glob(pattern); len(found) > 0 {
			sock = found[0]
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if sock == "" {
		t.Fatalf("no CLI socket at %s 15 s after the daemon answered", pattern)
	}
	conn, err := net.DialTimeout("unix", sock, 2*time.Second)
	if err != nil {
		t.Fatalf("the CLI socket at %s does not answer: %v", sock, err)
	}
	conn.Close()
}
