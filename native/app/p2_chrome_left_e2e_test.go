//go:build !js

package app

import (
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// p2NoChromeLeft fails the test if any Chrome process carrying dir (a card's
// profile under the run's own directory) is still running once cookrewd has
// gone: the leash's drop closes every card's Chrome (2026-12-03, entry.ts ·
// the leash), and 27 left by this file's full-view e2e said it had not. What
// it finds is killed, by pid and only under dir, so a failing run cleans up too.
// Call it after the daemon has exited.
func p2NoChromeLeft(t *testing.T, dir string) {
	t.Helper()
	left := p2ChromeUnder(dir)
	// A browser's helpers follow it out on their own; they get a moment to.
	for deadline := time.Now().Add(5 * time.Second); len(left) > 0 && time.Now().Before(deadline); left = p2ChromeUnder(dir) {
		time.Sleep(200 * time.Millisecond)
	}
	if len(left) == 0 {
		return
	}
	var lines []string
	for _, p := range left {
		lines = append(lines, strconv.Itoa(p.pid)+" (ppid "+strconv.Itoa(p.ppid)+") "+p.args)
		syscall.Kill(p.pid, syscall.SIGKILL)
	}
	t.Errorf("%d Chrome process(es) outlived cookrewd:\n%s", len(left), strings.Join(lines, "\n"))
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
