//go:build !js

// Package daemon launches cookrewd and holds it, as the Electron shell does
// (src/main/shell/index.ts · launchDaemon): fd 3 is the owner link (a named
// pipe on Windows: owner_windows.go), stdin is the leash (the daemon exits when
// the app goes), and its userData is its own folder, never the live app's.
package daemon

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/cookrew/cookrew-app/native/core/ownerlink"
)

// ExitRefused is cookrewd's exit code when it refuses to boot: sysexits'
// EX_CONFIG, src/main/daemon/exit-refused.ts · EXIT_REFUSED (its test reads this
// line). entry.ts leaves with it, not isolated where it must be or launched from
// a pane of its own session; the app shows it as a refusal, never a crash
// (crash_desktop.go · refusalOf, crash issue #141).
const ExitRefused = 78

// nativeShellEnv tells the daemon that its owner is this native app, which
// answers the shell's services as $shell:* (core/shell): electron-shim.ts ·
// launch.nativeShell reads it. Every daemon Launch starts is this app's.
const nativeShellEnv = "COOKREWD_SHELL=native"

// Options say what to run.
type Options struct {
	// Runtime runs the daemon's JavaScript: a plain node (the bundle's
	// cookrewd), or an Electron binary with ELECTRON_RUN_AS_NODE=1 (a
	// checkout's, and bundles packed with COOKREW_DAEMON_RUNTIME=electron).
	Runtime string
	// Entry is out/daemon/index.js.
	Entry string
	// UserData is the daemon's own folder (COOKREWD_USER_DATA).
	UserData string
	// Env adds to the environment, as "KEY=value".
	Env []string
	// Clean starts the environment empty instead of inheriting the app's
	// (Isolated sets it). Dir is the daemon's working directory (default:
	// the entry's folder).
	Clean bool
	// Scrub drops what would run code inside the daemon from the inherited
	// environment (scrubbed): the shipped daemon holds the account and the
	// secrets' key, and Electron's fuses used to refuse these for it — a plain
	// node has no fuses.
	Scrub bool
	Dir   string
	// Stdout and Stderr receive the daemon's logs; nil inherits the app's.
	Stdout, Stderr io.Writer
	// OnEvent receives the daemon's owner-window events.
	OnEvent ownerlink.EventFunc
}

// Daemon is a running cookrewd.
// ownerEnd is the app's end of the owner link while the daemon starts: a
// socketpair handed over as fd 3 (owner_unix.go), or on Windows a named pipe
// the daemon connects to, and the job its process tree lives in (owner_windows.go).
type ownerEnd interface {
	env() []string                                     // where the daemon finds its end
	prepare(cmd *exec.Cmd)                             // hands it over; how the process starts
	started(cmd *exec.Cmd) (io.ReadWriteCloser, error) // after Start: the app's end
	abort()                                            // the daemon did not start
	exited()                                           // the daemon's process has ended
}

type Daemon struct {
	Link   *ownerlink.Link
	cmd    *exec.Cmd
	leash  io.WriteCloser
	exited chan struct{}
	err    error
}

// Launch starts cookrewd and connects the owner link.
func Launch(o Options) (*Daemon, error) {
	if o.Runtime == "" || o.Entry == "" || o.UserData == "" {
		return nil, errors.New("daemon: Runtime, Entry and UserData are required")
	}
	if err := os.MkdirAll(o.UserData, 0o700); err != nil {
		return nil, err
	}
	end, err := newOwnerEnd()
	if err != nil {
		return nil, err
	}

	cmd := exec.Command(o.Runtime, o.Entry)
	cmd.Dir = o.Dir
	if cmd.Dir == "" {
		cmd.Dir = filepath.Dir(o.Entry)
	}
	var base []string
	if !o.Clean {
		base = os.Environ()
		if o.Scrub {
			base = scrubbed(base)
		}
	}
	cmd.Env = append(base, "ELECTRON_RUN_AS_NODE=1", "COOKREWD=1")
	cmd.Env = append(cmd.Env, end.env()...) // COOKREWD_OWNER_FD=3, or COOKREWD_OWNER_PIPE on Windows
	cmd.Env = append(cmd.Env,
		"COOKREWD_PARENT_PIPE=1",
		"COOKREWD_USER_DATA="+o.UserData,
		// Not left to the options: Bundle.Live and Side never carried it, and the
		// shipped daemon (0.7.0–0.7.3) served none of the shell's services.
		nativeShellEnv,
	)
	cmd.Env = append(cmd.Env, o.Env...)
	end.prepare(cmd)
	cmd.Stdout, cmd.Stderr = o.Stdout, o.Stderr
	if cmd.Stdout == nil {
		cmd.Stdout = os.Stdout
	}
	if cmd.Stderr == nil {
		cmd.Stderr = os.Stderr
	}
	leash, err := cmd.StdinPipe()
	if err != nil {
		end.abort()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		end.abort()
		return nil, fmt.Errorf("daemon: did not start: %w", err)
	}
	conn, err := end.started(cmd)
	if err != nil {
		cmd.Process.Kill()
		end.exited()
		return nil, err
	}
	d := &Daemon{Link: ownerlink.New(conn, o.OnEvent), cmd: cmd, leash: leash, exited: make(chan struct{})}
	go func() {
		err := cmd.Wait()
		if cmd.ProcessState != nil && cmd.ProcessState.ExitCode() == ExitRefused {
			err = fmt.Errorf("cookrewd refused to start (exit %d: see its log)", ExitRefused)
		}
		d.err = err
		d.Link.Close()
		end.exited() // Windows: its job closes, and what it left running ends with it
		close(d.exited)
	}()
	return d, nil
}

// Exited is closed when the daemon's process has ended; Err then says how.
func (d *Daemon) Exited() <-chan struct{} { return d.exited }

// Err is how the daemon ended (nil for a clean exit), valid after Exited.
func (d *Daemon) Err() error { return d.err }

// Pid is the daemon's process id (its crash reports carry it: core/crash · DaemonExit).
func (d *Daemon) Pid() int {
	if d.cmd.Process == nil {
		return 0
	}
	return d.cmd.Process.Pid
}

// ExitStatus is how the process ended, valid after Exited: its exit code, or
// the signal that ended it ("" when none). -1, "" before it has.
func (d *Daemon) ExitStatus() (code int, signal string) {
	st := d.cmd.ProcessState
	if st == nil {
		return -1, ""
	}
	if ws, ok := st.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return st.ExitCode(), ws.Signal().String()
	}
	return st.ExitCode(), ""
}

// Stop drops the leash, which ends the daemon (entry.ts exits when stdin ends).
func (d *Daemon) Stop() {
	d.leash.Close()
	d.Link.Close()
}

// scrubbedEnv names the variables a plain node runs code from before the daemon's
// own: preloads and flags (NODE_OPTIONS), module paths (NODE_PATH), and a folder of
// compiled code (NODE_COMPILE_CACHE): node runs what an entry there holds in place
// of compiling the daemon's source, and tells an entry of that source by its
// length and a checksum alone.
var scrubbedEnv = []string{"NODE_OPTIONS", "NODE_PATH", "NODE_REPL_EXTERNAL_MODULE", "NODE_COMPILE_CACHE"}

func scrubbed(env []string) []string {
	out := make([]string, 0, len(env))
next:
	for _, kv := range env {
		for _, k := range scrubbedEnv {
			if strings.HasPrefix(kv, k+"=") {
				continue next
			}
		}
		out = append(out, kv)
	}
	return out
}
