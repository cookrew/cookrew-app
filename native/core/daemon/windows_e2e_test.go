//go:build windows

package daemon

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/cookrew/cookrew-app/native/core/source"
	"golang.org/x/sys/windows"
)

// A REAL cookrewd ON WINDOWS (W1, native/WINDOWS.md): the checkout's daemon on
// the runtime the runner names (COOKREW_E2E_RUNTIME: Node 24.19.0 win-x64), over
// the named pipe, in its job; a Shell card made, typed into, and its answer read
// back through the link — a terminal round trip. The pane is PowerShell on
// ConPTY, as the daemon runs panes on Windows under MyGo (windows-panes.ts, W3).
func TestWindowsCookrewdTerminalRoundTrip(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	repo, _ := filepath.Abs("../../..")
	if _, err := os.Stat(filepath.Join(repo, "out", "daemon", "index.js")); err != nil {
		t.Fatal("cookrewd is not built: npm run daemon:build")
	}
	base, err := os.MkdirTemp("", "crw-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	opts, err := Isolated(base, repo, 18711)
	if err != nil {
		t.Fatal(err)
	}
	opts.Runtime = CheckoutRuntime(repo)
	var logs syncBuffer
	opts.Stdout, opts.Stderr = &logs, &logs
	owner := source.NewOwner()
	b := &shell.Bridge{Native: &e2eNative{}}
	opts.OnEvent = func(ch string, args []any) {
		if !b.Event(ch, args) {
			owner.Dispatch(ch, args)
		}
	}
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		d.Stop()
		select {
		case <-d.Exited():
		case <-time.After(30 * time.Second):
			t.Error("the daemon did not leave when its leash dropped")
		}
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	owner.Link = d.Link
	b.Send, b.Window = d.Link.Send, d.Link.Window
	d.Link.SetAsk(d.PipeAsk(b.Ask))
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatalf("the daemon did not answer over the pipe: %v", err)
	}
	// A card is made as the window makes one: through the machine's own door, over the pipe.
	raw, err := owner.CreateTerminal(ctx, map[string]any{"name": "W1 round trip", "preset": "Shell", "command": ""})
	if err != nil {
		t.Fatal(err)
	}
	var card struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(raw, &card) != nil || card.ID == "" {
		t.Fatalf("a new card was answered %s", raw)
	}
	var mu sync.Mutex
	var screen strings.Builder
	seen := func(s string) bool {
		mu.Lock()
		defer mu.Unlock()
		return strings.Contains(screen.String(), s)
	}
	go owner.Attach(ctx, card.ID, source.PtyStream{
		OnHello: func(source.Hello) {}, // the pane's size: Owner calls both, as the app's terminal takes both
		OnData: func(s string) {
			mu.Lock()
			screen.WriteString(s)
			mu.Unlock()
		},
	})
	// PowerShell is up once it shows its prompt; then the line goes in. What is
	// typed is not what comes back: ('pty-' + (40+2)) is pty-42 only once it runs.
	for until := time.Now().Add(60 * time.Second); !seen("PS "); time.Sleep(200 * time.Millisecond) {
		if time.Now().After(until) {
			mu.Lock()
			got := screen.String()
			mu.Unlock()
			t.Fatalf("no PowerShell prompt; the terminal showed %q", got)
		}
	}
	if err := owner.Input(ctx, card.ID, "Write-Output ('pty-' + (40+2))\r"); err != nil {
		t.Fatal(err)
	}
	for until := time.Now().Add(30 * time.Second); !seen("pty-42"); time.Sleep(200 * time.Millisecond) {
		if time.Now().After(until) {
			mu.Lock()
			got := screen.String()
			mu.Unlock()
			t.Fatalf("no pty-42 came back; the terminal showed %q", got)
		}
	}

	// THE CLI, OVER ITS NAMED PIPE (cli-transport.ts): published at
	// ~/.cookrew/socket, narrowed to this user by the app before it was, and the
	// real cli/cookrew.mjs answered through it — by the pointer, and by the guess.
	home := filepath.Join(longPath(base), "home")
	var pipe string
	for until := time.Now().Add(30 * time.Second); ; time.Sleep(200 * time.Millisecond) {
		if b, err := os.ReadFile(filepath.Join(home, ".cookrew", "socket")); err == nil && strings.HasPrefix(string(b), `\\.\pipe\cookrew-cli-`) {
			pipe = string(b)
			break
		}
		if time.Now().After(until) {
			t.Fatalf("no CLI pipe was published in %s", filepath.Join(home, ".cookrew", "socket"))
		}
	}
	// The pointer is published at boot, before the pipe is even listened on;
	// the app narrows it once the daemon asks ($shell:narrow-pipe).
	for until := time.Now().Add(30 * time.Second); ; time.Sleep(200 * time.Millisecond) {
		got, err := daclOf(pipe)
		if err == nil && got == usersAloneSDDL(t) {
			break
		}
		if time.Now().After(until) {
			t.Fatalf("%s was not made the user's alone: DACL %q (%v)", pipe, got, err)
		}
	}
	cli := func(env ...string) {
		t.Helper()
		run := exec.CommandContext(ctx, opts.Runtime, filepath.Join(repo, "cli", "cookrew.mjs"), "list", "--all")
		run.Env = append(append([]string{}, opts.Env...), env...)
		out, err := run.CombinedOutput()
		if err != nil {
			t.Fatalf("cookrew list --all (%v): %v\n%s", env, err, out)
		}
	}
	cli() // ~/.cookrew/socket: USERPROFILE is the daemon's home
	if err := os.Remove(filepath.Join(home, ".cookrew", "socket")); err != nil {
		t.Fatal(err)
	}
	cli() // no pointer: the pipe guessed from TEMP's runtime dir, as cliPipeName names it
}

// daclOf is the named pipe's DACL in SDDL, read through a client handle.
func daclOf(pipe string) (string, error) {
	w, err := windows.UTF16PtrFromString(pipe)
	if err != nil {
		return "", err
	}
	h, err := windows.CreateFile(w, windows.READ_CONTROL, 0, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		return "", err
	}
	defer windows.CloseHandle(h)
	sd, err := windows.GetSecurityInfo(h, windows.SE_KERNEL_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return "", err
	}
	return sd.String(), nil
}
