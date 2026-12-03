//go:build !js

package main

import (
	"fmt"
	"reflect"
	"testing"
)

// awakeSettled waits until every keep-awake call before it has run.
func awakeSettled() {
	done := make(chan struct{})
	awakeDo(func() { close(done) })
	<-done
}

func TestOpenGoesToTheSystem(t *testing.T) {
	var got []string
	ext, path, reveal := shellOpenExternal, shellOpenPath, shellReveal
	t.Cleanup(func() { shellOpenExternal, shellOpenPath, shellReveal = ext, path, reveal })
	shellOpenExternal = func(u string) error { got = append(got, "external "+u); return nil }
	shellOpenPath = func(p string) error { got = append(got, "path "+p); return fmt.Errorf("no application for %s", p) }
	shellReveal = func(p string) { got = append(got, "reveal "+p) }
	n := &nShell{}
	if err := n.Open("external", "https://cookrew.dev"); err != nil {
		t.Fatal(err)
	}
	if err := n.Open("path", `C:\x.unknown`); err == nil {
		t.Fatal("the system's refusal was lost")
	}
	if err := n.Open("reveal", `C:\Users\me\a.txt`); err != nil {
		t.Fatal(err)
	}
	if err := n.Open("run", "x"); err == nil {
		t.Fatal("an unknown op was opened")
	}
	if want := []string{"external https://cookrew.dev", `path C:\x.unknown`, `reveal C:\Users\me\a.txt`}; !reflect.DeepEqual(got, want) {
		t.Fatalf("opened %q", got)
	}
}

// One request per id, the display with it or not; asked again, the old one goes
// first; off lets it go; the daemon ending lets every one go.
func TestKeepAwakeHoldsOnePerID(t *testing.T) {
	var log []string
	made := 0
	old := keepAwakeFor
	t.Cleanup(func() {
		releaseAwake()
		awakeSettled()
		keepAwakeFor = old
	})
	keepAwakeFor = func(reason string, display bool) func() {
		made++
		n := made
		if reason != keepAwakeReason {
			t.Errorf("reason %q", reason)
		}
		log = append(log, fmt.Sprintf("take %d display=%v", n, display))
		return func() { log = append(log, fmt.Sprintf("let go %d", n)) }
	}
	n := &nShell{}
	n.KeepAwake(1, false, true)
	n.KeepAwake(2, true, true)
	n.KeepAwake(1, false, true) // asked again: one request still
	n.KeepAwake(1, false, false)
	n.KeepAwake(1, false, false) // nothing left to let go
	awakeSettled()
	want := []string{"take 1 display=false", "take 2 display=true", "let go 1", "take 3 display=false", "let go 3"}
	if !reflect.DeepEqual(log, want) {
		t.Fatalf("got %q", log)
	}
	releaseAwake()
	awakeSettled()
	if want = append(want, "let go 2"); !reflect.DeepEqual(log, want) {
		t.Fatalf("after the daemon went: %q", log)
	}
}
