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

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The update check under the native shell: launched with COOKREWD_UPDATES=1
// (connect_desktop.go, from a bundle), cookrewd keeps the check that a
// packaged Electron app had (update-check.ts), with no installer of its own:
// auto false, the release it knows published, the install left to the shell
// (native/core/update). Without the switch a daemon has no check at all, as a
// source build has none. The saved check is seeded, so nothing asks GitHub.
func TestRealCookrewdUpdateCheck(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	for _, tc := range []struct {
		shell   bool
		prefs   string
		channel string
		release string
	}{
		{true, "", "stable", "99.0.0"},
		{true, `"updateChannel":"preview",`, "preview", "99.0.0-preview.2"},
		{false, "", "stable", "99.0.0"},
	} {
		repo, _ := filepath.Abs("../../..")
		base, err := os.MkdirTemp("/tmp", "cru-")
		if err != nil {
			t.Fatal(err)
		}
		defer os.RemoveAll(base)
		opts, err := Isolated(base, repo, 18731)
		if err != nil {
			t.Fatal(err)
		}
		if tc.shell {
			opts.Env = append(opts.Env, "COOKREWD_UPDATES=1")
		}
		// Checked a minute ago, a newer release known: the next ask is six hours away.
		saved := filepath.Join(base, "home", ".cookrew", "update-check.json")
		if err := os.MkdirAll(filepath.Dir(saved), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(saved, []byte(`{`+tc.prefs+`"on":true,"checkedAt":`+itoa(int(time.Now().UnixMilli()-60_000))+
			`,"latest":{"version":"`+tc.release+`","url":"https://github.com/cookrew/cookrew-app/releases/tag/v`+tc.release+`"}}`), 0o600); err != nil {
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
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		owner.Link = d.Link
		if _, err := owner.Workspace(ctx); err != nil {
			t.Fatal(err)
		}
		raw, err := owner.UpdateStatus(ctx)
		cancel()
		d.Stop()
		<-d.Exited()
		if err != nil {
			t.Fatalf("update:status: %v\n%s", err, logs.String())
		}
		if !tc.shell {
			if string(raw) != "null" {
				t.Fatalf("a daemon not under the shell has a check: %s", raw)
			}
			continue
		}
		var st struct {
			On, Auto      bool
			Install       string
			UpdateChannel string `json:"updateChannel"`
			Available     *struct{ Version, URL string }
		}
		if err := json.Unmarshal(raw, &st); err != nil || !st.On || st.Auto || st.Install != "page" || st.UpdateChannel != tc.channel || st.Available == nil || st.Available.Version != tc.release {
			t.Fatalf("under the shell: %s (%v)\n%s", raw, err, logs.String())
		}
	}
}
