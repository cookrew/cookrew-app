package daemon_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/daemon"
	"github.com/cookrew/cookrew-app/native/core/source"
)

func TestProbeRemoteDesk(t *testing.T) {
	if os.Getenv("COOKREW_PROBE") != "1" {
		t.Skip("probe")
	}
	repo, _ := filepath.Abs("../../..")
	base, _ := os.MkdirTemp("/tmp", "probe-")
	defer os.RemoveAll(base)
	opts, err := daemon.Isolated(base, repo, 18791)
	if err != nil {
		t.Fatal(err)
	}
	opts.Runtime = filepath.Join(repo, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
	var logs []byte
	opts.Stdout, opts.Stderr = &writer{&logs}, &writer{&logs}
	owner := source.NewOwner()
	opts.OnEvent = owner.Dispatch
	d, err := daemon.Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Stop()
	owner.Link = d.Link
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	for _, ch := range []string{"use:remote-access", "use:screen-settings", "use:sources"} {
		args := []any{}
		if ch == "use:screen-settings" {
			args = []any{"accessibility"}
		}
		started := time.Now()
		out, err := d.Link.Invoke(ctx, ch, args...)
		t.Logf("%s → %.1fs err=%v out=%.300s", ch, time.Since(started).Seconds(), err, mustJSON(out))
	}
}

func mustJSON(v any) string { b, _ := json.Marshal(v); return string(b) }

type writer struct{ to *[]byte }

func (w *writer) Write(p []byte) (int, error) { *w.to = append(*w.to, p...); return len(p), nil }
