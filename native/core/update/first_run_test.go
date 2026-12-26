//go:build darwin

package update

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A download that checked out is run once, the staged bundle and not the running
// one, and it is ready only afterwards: a restart cannot come before macOS has
// looked at it. Asked for again, it is not run again.
func TestFetchFirstRunsWhatCheckedOut(t *testing.T) {
	root := t.TempDir()
	bundle(t, root, "NT8ZMJPJMR", "dev.cookrew.app", "0.6.109")
	var rl relaunch
	in := installer(t, root, serve(t, publish(t, "NT8ZMJPJMR", "dev.cookrew.app", "0.6.110", false)), &rl)
	type run struct{ app, ready, binary string }
	var runs []run
	in.FirstRun = func(_ context.Context, app string) {
		b, _ := os.ReadFile(filepath.Join(app, "Contents", "MacOS", "Cookrew"))
		runs = append(runs, run{app, in.Ready(), string(b)})
	}
	ctx := context.Background()
	if v, err := in.Fetch(ctx, "0.6.110"); err != nil || v != "0.6.110" {
		t.Fatalf("fetch: %q %v", v, err)
	}
	if len(runs) != 1 {
		t.Fatalf("run %d times: %+v", len(runs), runs)
	}
	got := runs[0]
	if got.binary != "binary 0.6.110" || got.app == in.Bundle || !strings.HasPrefix(got.app, root+string(filepath.Separator)+".Cookrew.app.update-") {
		t.Fatalf("what was run is not the staged download: %+v", got)
	}
	if got.ready != "" || in.Ready() != "0.6.110" {
		t.Fatalf("ready %q while it ran, %q after: it is ready only once it has run", got.ready, in.Ready())
	}
	if _, err := in.Fetch(ctx, "0.6.110"); err != nil || len(runs) != 1 {
		t.Fatalf("asked again: %v, run %d times", err, len(runs))
	}
}

// program writes a stand-in for the bundle's program and answers the bundle.
func program(t *testing.T, script string) string {
	t.Helper()
	app := filepath.Join(t.TempDir(), "Cookrew.app")
	file := filepath.Join(app, filepath.FromSlash(firstRunProgram))
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	return app
}

// The program is started once, with "--version" alone, as a node, and with nothing
// of this process's environment: what would run code in a node is the person's.
func TestFirstRunStartsTheProgramToSayItsVersion(t *testing.T) {
	t.Setenv("NODE_OPTIONS", "--require /of/the/person.js")
	t.Setenv("COOKREW_OF_THE_PERSON", "1")
	app := program(t, "printf '%s\\n' \"$#\" \"$@\" >> \"$0.args\"\nenv >> \"$0.env\"\n")
	FirstRunOf(firstRunProgram)(context.Background(), app)
	file := filepath.Join(app, filepath.FromSlash(firstRunProgram))
	args, err := os.ReadFile(file + ".args")
	if err != nil || string(args) != "1\n--version\n" {
		t.Fatalf("started with %q (%v); it is started once, with --version alone", args, err)
	}
	env, _ := os.ReadFile(file + ".env")
	if !strings.Contains(string(env), "ELECTRON_RUN_AS_NODE=1\n") {
		t.Fatalf("not started as a node: %q", env)
	}
	for _, mine := range []string{"NODE_OPTIONS", "COOKREW_OF_THE_PERSON", "HOME="} {
		if strings.Contains(string(env), mine) {
			t.Fatalf("it was handed %s of this process's environment", mine)
		}
	}
}

// A program that does not go is ended after the limit, and one that is missing or
// fails is nothing: the download stays as ready as it was.
func TestFirstRunEndsAProgramThatStays(t *testing.T) {
	limit := firstRunLimit
	firstRunLimit = 300 * time.Millisecond
	t.Cleanup(func() { firstRunLimit = limit })

	app := program(t, "echo $$ > \"$0.pid\"\nexec sleep 30\n")
	start := time.Now()
	FirstRunOf(firstRunProgram)(context.Background(), app)
	if took := time.Since(start); took < 250*time.Millisecond || took > 5*time.Second {
		t.Fatalf("it came back after %v; the limit is %v", took, firstRunLimit)
	}
	text, err := os.ReadFile(filepath.Join(app, filepath.FromSlash(firstRunProgram)) + ".pid")
	if err != nil {
		t.Fatal("the stand-in never ran: ", err)
	}
	pid, _ := strconv.Atoi(strings.TrimSpace(string(text)))
	if pid <= 0 || syscall.Kill(pid, 0) == nil {
		t.Fatalf("the program (pid %d) outlived its first run", pid)
	}

	FirstRunOf("Contents/MacOS/none")(context.Background(), app)
	FirstRunOf(firstRunProgram)(context.Background(), program(t, "exit 7\n"))
}

// The program is the daemon's runtime, by the name the launcher runs: read from its
// source, so a rename there fails here. And this process's installer does run it.
func TestTheFirstRunIsOfTheDaemonsRuntime(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "daemon", "bundle.go"))
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`const RuntimeName = "(\w+)"`).FindSubmatch(src)
	if m == nil {
		t.Fatal("core/daemon no longer names its runtime in RuntimeName: change this test with it")
	}
	if want := "Contents/MacOS/" + string(m[1]); firstRunProgram != want {
		t.Fatalf("the first run is of %s, the daemon's runtime is %s", firstRunProgram, want)
	}
	if Running().FirstRun == nil {
		t.Fatal("the running app's installer does not run a download once")
	}
}
