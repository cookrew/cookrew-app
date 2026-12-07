//go:build windows

package daemon

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// W1 (native/WINDOWS.md): the owner link and the job, on the runner.

// The pipe opens for the user the app runs as, and nobody else: one ACE, theirs.
func TestOwnerPipeIsTheUsersAlone(t *testing.T) {
	p, err := listenOwnerPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer p.abort()
	if !strings.HasPrefix(p.name, `\\.\pipe\cookrewd-owner-`) || len(p.name) < len(`\\.\pipe\cookrewd-owner-`)+32 {
		t.Fatalf("name %q", p.name)
	}
	sd, err := windows.GetSecurityInfo(p.h, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatal(err)
	}
	u, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	if sddl := sd.String(); sddl != usersAloneSDDL(t) {
		t.Fatalf("the pipe's DACL is %q, not the user's alone (%s: %q)", sddl, u.User.Sid, usersAloneSDDL(t))
	}
	// One instance, first: nobody can stand a second server up under its name.
	name, _ := windows.UTF16PtrFromString(p.name)
	if h, err := windows.CreateNamedPipe(name, windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_OVERLAPPED, windows.PIPE_TYPE_BYTE, 1, 512, 512, 0, nil); err == nil {
		windows.CloseHandle(h)
		t.Fatal("a second server took the pipe's name")
	}
}

// What the app writes before the daemon has connected is held, and arrives first.
func TestOwnerPipeHoldsEarlyWrites(t *testing.T) {
	p, err := listenOwnerPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	go p.accept()
	if _, err := p.Write([]byte("early\n")); err != nil {
		t.Fatal(err)
	}
	name, _ := windows.UTF16PtrFromString(p.name)
	h, err := windows.CreateFile(name, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OVERLAPPED, 0)
	if err != nil {
		t.Fatal(err)
	}
	daemonEnd := os.NewFile(uintptr(h), "daemon end")
	defer daemonEnd.Close()
	if _, err := p.Write([]byte("later\n")); err != nil {
		t.Fatal(err)
	}
	r := bufio.NewReader(daemonEnd)
	for _, want := range []string{"early\n", "later\n"} {
		daemonEnd.SetReadDeadline(time.Now().Add(5 * time.Second))
		if got, err := r.ReadString('\n'); err != nil || got != want {
			t.Fatalf("read %q, %v; want %q", got, err, want)
		}
	}
	if _, err := daemonEnd.Write([]byte("back\n")); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 5)
	if n, err := p.Read(buf); err != nil || string(buf[:n]) != "back\n" {
		t.Fatalf("app read %q, %v", buf[:n], err)
	}
}

// A daemon that started a process of its own (as cookrewd starts Chrome and the
// shells), and does not leave when its leash drops: the job is what ends them.
const lingeringDaemon = `
const net = require('node:net')
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const sock = net.connect(process.env.COOKREWD_OWNER_PIPE)
sock.on('error', () => {})
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore' })
fs.writeFileSync(process.env.W1_PIDS + '.tmp', process.pid + ' ' + child.pid)
fs.renameSync(process.env.W1_PIDS + '.tmp', process.env.W1_PIDS)
if (process.env.W1_LEAVE === '1') setTimeout(() => process.exit(0), 300)
else setInterval(() => {}, 1e9)
`

// W1_APP: this test binary, run again as the app that holds the daemon.
func TestMain(m *testing.M) {
	if os.Getenv("W1_APP") == "1" {
		d, err := Launch(Options{Runtime: os.Getenv("W1_NODE"), Entry: os.Getenv("W1_ENTRY"), UserData: os.Getenv("W1_USERDATA"), Env: []string{"W1_PIDS=" + os.Getenv("W1_PIDS"), "W1_LEAVE=" + os.Getenv("W1_LEAVE")}})
		if err != nil {
			os.Exit(3)
		}
		<-d.Exited()
		time.Sleep(time.Hour) // the daemon left: the app stays, its job closed
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// startHolder runs the app in its own process and waits for the daemon's and its
// child's pids.
func startHolder(t *testing.T, leave bool) (app *exec.Cmd, daemon, child int) {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not found")
	}
	dir := t.TempDir()
	entry := filepath.Join(dir, "daemon.cjs")
	if err := os.WriteFile(entry, []byte(lingeringDaemon), 0o644); err != nil {
		t.Fatal(err)
	}
	pids := filepath.Join(dir, "pids")
	app = exec.Command(os.Args[0], "-test.run=^$")
	app.Env = append(os.Environ(), "W1_APP=1", "W1_NODE="+node, "W1_ENTRY="+entry, "W1_USERDATA="+filepath.Join(dir, "ud"), "W1_PIDS="+pids, "W1_LEAVE="+map[bool]string{true: "1", false: "0"}[leave])
	if err := app.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { app.Process.Kill(); app.Wait() })
	for until := time.Now().Add(30 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		if b, err := os.ReadFile(pids); err == nil {
			f := strings.Fields(string(b))
			daemon, _ = strconv.Atoi(f[0])
			child, _ = strconv.Atoi(f[1])
			return app, daemon, child
		}
		if time.Now().After(until) {
			t.Fatal("the daemon never said its pids")
		}
	}
}

func awaitGone(t *testing.T, what string, pids ...int) {
	t.Helper()
	for until := time.Now().Add(10 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		alive := []int{}
		for _, pid := range pids {
			if processAlive(pid) {
				alive = append(alive, pid)
			}
		}
		if len(alive) == 0 {
			return
		}
		if time.Now().After(until) {
			t.Fatalf("%s: still running %v", what, alive)
		}
	}
}

// The app crashes (TerminateProcess, nothing runs on its way out): its daemon
// and what the daemon started end with it.
func TestDaemonDiesWithTheApp(t *testing.T) {
	app, daemon, child := startHolder(t, false)
	if !processAlive(daemon) || !processAlive(child) {
		t.Fatal("the daemon or its child is not running")
	}
	app.Process.Kill()
	app.Wait()
	awaitGone(t, "the app was killed", daemon, child)
}

// The daemon leaves on its own and leaves a process behind: the app closes its
// job, and the process ends (a Chrome or a shell cookrewd did not stop).
func TestLeftoversEndWithTheDaemon(t *testing.T) {
	_, daemon, child := startHolder(t, true)
	awaitGone(t, "the daemon exited", daemon, child)
}

// The daemon never sees an 8.3 short name (longpath_windows.go): %TEMP% is one on
// the runners, and fs.watch under it took a real cookrewd down.
func TestLongPathSpellsShortNamesOut(t *testing.T) {
	long := t.TempDir()
	w, _ := windows.UTF16PtrFromString(long)
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetShortPathName(w, &buf[0], uint32(len(buf)))
	if err != nil || n == 0 {
		t.Skipf("no short name for %s: %v", long, err)
	}
	short := windows.UTF16ToString(buf[:n])
	if got := longPath(short); !strings.EqualFold(got, longPath(long)) || strings.Contains(got, "~") {
		t.Fatalf("longPath(%q) = %q; the long one is %q", short, got, longPath(long))
	}
	env := []string{"TEMP=" + short, "Tmp=" + short, "PATH=" + short}
	longTemp(env)
	if strings.Contains(env[0], "~") || strings.Contains(env[1], "~") || env[2] != "PATH="+short {
		t.Fatalf("longTemp: %q", env)
	}
}

// usersAloneSDDL is a protected DACL with one ACE, full access for the current
// user, as SDDL writes it back (a well-known account by its alias: the runners
// run as the built-in Administrator, LA).
func usersAloneSDDL(t *testing.T) string {
	t.Helper()
	u, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;;FA;;;" + u.User.Sid.String() + ")")
	if err != nil {
		t.Fatal(err)
	}
	return sd.String()
}

// A pipe made with Windows' default security (as libuv makes the CLI's) is
// narrowed to the user, for every instance after; and nothing but a Cookrew CLI
// pipe served by the given process is.
func TestNarrowPipe(t *testing.T) {
	name := fmt.Sprintf(`\\.\pipe\cookrew-cli-%016x`, uint64(time.Now().UnixNano()))
	w, _ := windows.UTF16PtrFromString(name)
	// NarrowPipe opens the pipe as a client, and a client takes a listening
	// instance: the daemon's libuv keeps several listening, so here each call
	// that opens gets one of its own, or the next finds them all busy.
	instance := func() windows.Handle {
		t.Helper()
		h, err := windows.CreateNamedPipe(w, windows.PIPE_ACCESS_DUPLEX, windows.PIPE_TYPE_BYTE, windows.PIPE_UNLIMITED_INSTANCES, 512, 512, 0, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { windows.CloseHandle(h) })
		return h
	}
	first := instance()
	if err := NarrowPipe(`\\.\pipe\something-else`, 0); err == nil {
		t.Fatal("a pipe that is not the CLI's was narrowed")
	}
	if err := NarrowPipe(name, os.Getpid()+1); err == nil {
		t.Fatal("a pipe another process serves was narrowed")
	}
	if sd, err := windows.GetSecurityInfo(first, windows.SE_KERNEL_OBJECT, windows.DACL_SECURITY_INFORMATION); err != nil || sd.String() == usersAloneSDDL(t) {
		t.Fatalf("refused, yet narrowed (or unreadable): %v %v", sd, err)
	}
	instance() // for the call that narrows
	if err := NarrowPipe(name, os.Getpid()); err != nil {
		t.Fatal(err)
	}
	later := instance() // made after: it has the pipe's DACL too
	for _, h := range []windows.Handle{first, later} {
		sd, err := windows.GetSecurityInfo(h, windows.SE_KERNEL_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		if got := sd.String(); got != usersAloneSDDL(t) {
			t.Fatalf("instance %v: DACL %q, not the user's alone", h, got)
		}
	}
}
