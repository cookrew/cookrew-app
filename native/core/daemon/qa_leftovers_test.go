//go:build darwin

package daemon

import (
	"bufio"
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// WHAT A QA RUN MUST NOT LEAVE BEHIND (P8, 12-03). A daemon's own children go with it, but
// a herdr server daemonizes (ppid 1): every TestSideCopyQA run left the two side copies'
// servers running, each with its panes' pseudo-terminals, until the Mac's 511 were spent
// (12-03, about 11:40: the owner's Cookrew and every lane could not open a terminal).
// Waiting for the daemons (stopAndWait) could not see them. So a QA test ends by looking
// for anything of its own still alive — herdr or not: any process whose command line or
// environment names one of the run's folders — and fails on each, after killing it, so a
// failing run leaves nothing behind either.

type leftover struct {
	pid  int
	cmd  string // its command line, without the environment
	ptys int    // pseudo-terminal masters it holds
}

// watchLeftovers registers, as a cleanup, noLeftovers for dirs, and notes how many
// pseudo-terminals are in use on the machine now, to log beside the count after. Call it
// once dirs exist and before the daemons start: cleanups run last-registered first, so it
// runs after the daemons' own stops and before the folders' removal.
func watchLeftovers(t *testing.T, dirs ...string) {
	t.Helper()
	before := ptyHolders()
	t.Cleanup(func() {
		noLeftovers(t, dirs...)
		// The machine's count moves with other work (the app in use, other lanes), so it is
		// logged; what the run itself holds is what noLeftovers fails on.
		t.Logf("pseudo-terminals in use on this Mac: %d before the run, %d after", total(before), total(ptyHolders()))
	})
}

// noLeftovers fails t for each process, other than this test and its parents, still
// running with one of dirs on its command line or in its environment — after killing it.
func noLeftovers(t *testing.T, dirs ...string) {
	t.Helper()
	found := leftovers(t, dirs)
	for _, l := range found {
		t.Errorf("left running after the test: pid %d, holding %d pseudo-terminal(s): %s", l.pid, l.ptys, l.cmd)
	}
	// Panes die with the server that holds their masters (a hangup); a second look kills
	// whatever ignored it.
	for round := 0; round < 3 && len(found) > 0; round++ {
		killLeftovers(found)
		found = leftovers(t, dirs)
	}
	for _, l := range found {
		t.Errorf("could not stop pid %d: %s", l.pid, l.cmd)
	}
}

// leftovers lists the processes, other than this test, its parents and its own ps, whose
// command line or environment (ps -E: the same user's) names one of dirs, or the real
// path one of them resolves to.
func leftovers(t *testing.T, dirs []string) []leftover {
	t.Helper()
	var needles []string
	for _, d := range dirs {
		if d == "" {
			continue
		}
		needles = append(needles, d)
		if real, err := filepath.EvalSymlinks(d); err == nil && real != d {
			needles = append(needles, real)
		}
	}
	if len(needles) == 0 {
		return nil
	}
	ps := exec.Command("/bin/ps", "-E", "-ww", "-ax", "-o", "pid=,ppid=,command=")
	out, err := ps.Output()
	if err != nil {
		t.Errorf("ps: %v", err)
		return nil
	}
	type proc struct {
		ppid int
		line string
	}
	procs := map[int]proc{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 0, 1<<20), 16<<20)
	for sc.Scan() {
		line := strings.TrimLeft(sc.Text(), " ")
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		pid, err1 := strconv.Atoi(f[0])
		ppid, err2 := strconv.Atoi(f[1])
		if err1 != nil || err2 != nil {
			continue
		}
		rest := strings.TrimLeft(line[len(f[0]):], " ")
		rest = strings.TrimLeft(rest[len(f[1]):], " ")
		procs[pid] = proc{ppid, rest}
	}
	mine := map[int]bool{ps.Process.Pid: true}
	for p := os.Getpid(); p > 1 && !mine[p]; p = procs[p].ppid {
		mine[p] = true
	}
	holders := ptyHolders()
	var found []leftover
	for pid, p := range procs {
		if mine[pid] {
			continue
		}
		for _, n := range needles {
			if strings.Contains(p.line, n) {
				found = append(found, leftover{pid: pid, cmd: commandOf(pid), ptys: holders[pid]})
				break
			}
		}
	}
	sort.Slice(found, func(i, j int) bool { return found[i].pid < found[j].pid })
	return found
}

// commandOf is a process's command line alone (ps without -E), clipped for a message.
func commandOf(pid int) string {
	out, _ := exec.Command("/bin/ps", "-ww", "-o", "command=", "-p", strconv.Itoa(pid)).Output()
	cmd := strings.TrimSpace(string(out))
	if len(cmd) > 160 {
		cmd = cmd[:160] + "…"
	}
	if cmd == "" {
		return "(gone)"
	}
	return cmd
}

// ptyHolders counts, per process, the pseudo-terminal masters it holds (lsof /dev/ptmx:
// one line per open master, the count `lsof -n -P /dev/ptmx | tail -n +2 | wc -l` sums).
func ptyHolders() map[int]int {
	out, _ := exec.Command("/usr/sbin/lsof", "-nP", "-F", "pf", "/dev/ptmx").Output() // exit 1: none open
	holders := map[int]int{}
	pid := 0
	for _, line := range strings.Split(string(out), "\n") {
		switch {
		case strings.HasPrefix(line, "p"):
			pid, _ = strconv.Atoi(line[1:])
		case strings.HasPrefix(line, "f") && pid > 0:
			holders[pid]++
		}
	}
	return holders
}

func total(holders map[int]int) int {
	n := 0
	for _, c := range holders {
		n += c
	}
	return n
}

// killLeftovers SIGKILLs each and waits up to 10 s for them to be gone. Not SIGTERM: a
// herdr server writes its session out when terminated, and a leaked one's session need
// not be its own (12-03: 19 snapshots and a backup in the app in use's session folder).
func killLeftovers(found []leftover) {
	for _, l := range found {
		_ = syscall.Kill(l.pid, syscall.SIGKILL)
	}
	deadline := time.Now().Add(10 * time.Second)
	for _, l := range found {
		for time.Now().Before(deadline) && syscall.Kill(l.pid, 0) == nil {
			time.Sleep(100 * time.Millisecond)
		}
	}
}
