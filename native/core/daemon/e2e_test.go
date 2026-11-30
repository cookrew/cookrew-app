//go:build !js

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// TestRealCookrewd launches the repository's cookrewd, isolated, and reads
// the workspace over the owner link as the desktop app does.
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./core/daemon -run Real -v
func TestRealCookrewd(t *testing.T) {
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

	opts, err := Isolated(base, repo, 18659)
	if err != nil {
		t.Fatal(err)
	}
	opts.Runtime = filepath.Join(repo, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
	var logs bytes.Buffer
	opts.Stdout, opts.Stderr = &logs, &logs
	events := make(chan string, 64)
	opts.OnEvent = func(ch string, _ []any) {
		select {
		case events <- ch:
		default:
		}
	}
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
	var ws any
	for {
		ws, err = d.Link.Invoke(ctx, "workspace:get")
		if err == nil || ctx.Err() != nil {
			break
		}
		time.Sleep(300 * time.Millisecond) // handlers register as main boots
	}
	if err != nil {
		t.Fatalf("workspace:get: %v", err)
	}
	b, _ := json.Marshal(ws)
	var w struct {
		Name  string            `json:"name"`
		Nodes []json.RawMessage `json:"nodes"`
	}
	if err := json.Unmarshal(b, &w); err != nil || w.Name == "" {
		t.Fatalf("workspace %s (%v)", b, err)
	}
	list, err := d.Link.Invoke(ctx, "workspace:list")
	if err != nil {
		t.Fatalf("workspace:list: %v", err)
	}
	lb, _ := json.Marshal(list)
	t.Logf("workspace %q, %d cards; list %s", w.Name, len(w.Nodes), truncate(lb, 300))
}

func truncate(b []byte, n int) string {
	if len(b) > n {
		return string(b[:n]) + "…"
	}
	return string(b)
}

