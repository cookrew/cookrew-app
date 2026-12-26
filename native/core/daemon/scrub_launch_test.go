//go:build !js

package daemon

import (
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"
)

// The shipped daemon (Bundle.Live: Scrub) is started without the variables of
// scrubbedEnv, whatever the person's environment holds, and with the rest of it.
// A daemon that is not scrubbed is started with them all: the control, which
// shows that the stand-in tells what it was started with.
func TestLaunchStartsAScrubbedDaemonWithNoneOfThem(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a /bin/sh stand-in")
	}
	const kept = "NODE_EXTRA_CA_CERTS"
	names := append([]string{kept}, scrubbedEnv...)
	sort.Strings(names)
	for _, name := range names {
		t.Setenv(name, "/of/the/person")
	}
	if got := startedWith(t, names, true); got != kept {
		t.Fatalf("a scrubbed daemon was started with %q; of these names it may have %s alone", got, kept)
	}
	if got, all := startedWith(t, names, false), strings.Join(names, " "); got != all {
		t.Fatalf("a daemon that is not scrubbed was started with %q, not with %q: the stand-in does not tell", got, all)
	}
}

// startedWith launches a stand-in for the daemon and says which of the names were
// in the environment it was started with.
func startedWith(t *testing.T, names []string, scrub bool) string {
	t.Helper()
	dir := t.TempDir()
	entry := filepath.Join(dir, "daemon.sh")
	// It writes the names alone, never a value, then holds the leash (stdin) like entry.ts.
	script := "env | grep -E '^(" + strings.Join(names, "|") + ")=' | cut -d= -f1 | sort > \"$COOKREWD_USER_DATA/names.part\"\n" +
		"mv \"$COOKREWD_USER_DATA/names.part\" \"$COOKREWD_USER_DATA/names.txt\"\n" +
		"cat >/dev/null\n"
	if err := os.WriteFile(entry, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	userData := filepath.Join(dir, "userdata")
	d, err := Launch(Options{Runtime: "/bin/sh", Entry: entry, UserData: userData, Scrub: scrub})
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(userData, "names.txt")
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(file); err == nil || time.Now().After(deadline) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	d.Stop()
	select {
	case <-d.Exited():
	case <-time.After(5 * time.Second):
		t.Fatal("the stand-in did not end with its leash")
	}
	got, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join(strings.Fields(string(got)), " ")
}
