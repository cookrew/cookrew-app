//go:build !js

package app

import (
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

// p2NoChromeLeft fails the test if Chrome under dir (a card's profile in the
// run's own directory) outlived cookrewd: the leash's drop closes every card's
// Chrome (2026-12-03, daemon/leash.ts), and 27 left by this file's full-view
// e2e said it had not. The browser itself must be gone once cookrewd is; its
// helpers are killed with it, by its process group (headless-chrome.ts ·
// trackChrome), and get a bounded moment more to finish dying on a loaded
// machine. What is found is killed, by pid and only under dir, so a failing run
// cleans up too. Call it after the daemon has exited.
func p2NoChromeLeft(t *testing.T, dir string) {
	t.Helper()
	browsers := func(ps []p2ChromeProc) []p2ChromeProc {
		var b []p2ChromeProc
		for _, p := range ps {
			if !strings.Contains(p.args, "--type=") {
				b = append(b, p)
			}
		}
		return b
	}
	left := p2ChromeUnder(dir)
	for deadline := time.Now().Add(5 * time.Second); len(browsers(left)) > 0 && time.Now().Before(deadline); left = p2ChromeUnder(dir) {
		time.Sleep(200 * time.Millisecond)
	}
	what := "Chrome process(es) outlived cookrewd, the browser among them"
	if len(browsers(left)) == 0 {
		what = "Chrome helper(s) still running 10 s after their browser and cookrewd were gone"
		for deadline := time.Now().Add(10 * time.Second); len(left) > 0 && time.Now().Before(deadline); left = p2ChromeUnder(dir) {
			time.Sleep(200 * time.Millisecond)
		}
	}
	if len(left) == 0 {
		return
	}
	var lines []string
	for _, p := range left {
		lines = append(lines, strconv.Itoa(p.pid)+" (ppid "+strconv.Itoa(p.ppid)+") "+p.args)
		if proc, err := os.FindProcess(p.pid); err == nil {
			proc.Kill() // SIGKILL on Unix, TerminateProcess on Windows (where syscall.Kill is not)
		}
	}
	t.Errorf("%d %s:\n%s", len(left), what, strings.Join(lines, "\n"))
}

type p2ChromeProc struct {
	pid, ppid int
	args      string
}

// p2ChromeUnder is every Chrome process (a browser or one of its helpers) whose arguments carry dir.
func p2ChromeUnder(dir string) []p2ChromeProc {
	out, err := exec.Command("ps", "-Aww", "-o", "pid=,ppid=,args=").Output()
	if err != nil {
		return nil
	}
	var found []p2ChromeProc
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		args := strings.Join(f[2:], " ")
		if !strings.Contains(args, dir) || !(strings.Contains(args, "Google Chrome") || strings.Contains(args, "Chromium")) {
			continue
		}
		pid, _ := strconv.Atoi(f[0])
		ppid, _ := strconv.Atoi(f[1])
		found = append(found, p2ChromeProc{pid, ppid, args})
	}
	return found
}
