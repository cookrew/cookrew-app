//go:build darwin

package daemon

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// TestPackagedAccountQA drives the side bundle's actual asar daemon over its
// owner link, using isolated homes and a fresh loopback registry. It exercises
// the backend of the desktop flows. The native views and live side-mode
// isolation need a separate window run.
func TestPackagedAccountQA(t *testing.T) {
	appPath := os.Getenv("COOKREW_QA_SIDE_APP")
	if appPath == "" {
		t.Skip("set COOKREW_QA_SIDE_APP to an unpacked Cookrew MyGo.app")
	}
	appPath, err := filepath.EvalSymlinks(appPath)
	if err != nil || !filepath.IsAbs(appPath) || filepath.Base(appPath) != "Cookrew MyGo.app" {
		t.Fatal("expected an absolute path to an unpacked Cookrew MyGo.app")
	}
	plist := exec.Command("/usr/bin/plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", filepath.Join(appPath, "Contents", "Info.plist"))
	id, err := plist.Output()
	if err != nil || string(bytes.TrimSpace(id)) != "dev.cookrew.app.side" {
		t.Fatal("expected the parallel bundle identifier")
	}
	bundle, ok := BundleOf(filepath.Join(appPath, "Contents", "MacOS", "Cookrew"))
	if !ok {
		t.Fatal("missing packaged daemon")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	dir := t.TempDir()
	repo, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	fixture := filepath.Join(dir, "registry.cjs")
	build := exec.CommandContext(ctx, filepath.Join(repo, "node_modules", ".bin", "esbuild"), "native/packaging/qa-registry.ts", "--bundle", "--platform=node", "--outfile="+fixture)
	build.Dir = repo
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build registry fixture: %v\n%s", err, out)
	}
	registry := exec.CommandContext(ctx, "node", fixture, filepath.Join(dir, "registry"))
	registry.Env = []string{"HOME=" + dir, "PATH=" + DaemonPath}
	pipe, err := registry.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := registry.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = registry.Process.Kill(); _ = registry.Wait() }()
	line, err := bufio.NewReader(pipe).ReadString('\n')
	origin := string(bytes.TrimSpace([]byte(line)))
	u, urlErr := url.Parse(origin)
	if err != nil || urlErr != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		t.Fatal("fixture did not announce a loopback registry")
	}

	newBase := func() string {
		t.Helper()
		base, err := os.MkdirTemp("/tmp", "crn-qa-")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.RemoveAll(base) })
		// Registered after the removal, so it runs before it, and before each daemon's stop
		// (registered later still) has run: nothing of the run may outlive it.
		watchLeftovers(t, base)
		return base
	}
	launch := func(base string) (*source.Owner, func()) {
		t.Helper()
		port := qaMobilePort(t)
		opts, err := bundle.Isolated(base, port)
		if err != nil {
			t.Fatal(err)
		}
		opts.Env = append(opts.Env, "COOKREW_REGISTRY="+origin, "COOKREW_SHELL=native")
		log, err := os.CreateTemp(dir, "daemon-*.log")
		if err != nil {
			t.Fatal(err)
		}
		defer log.Close()
		opts.Stdout, opts.Stderr = log, log
		owner := source.NewOwner()
		opts.OnEvent = owner.Dispatch
		d, err := Launch(opts)
		if err != nil {
			t.Fatal(err)
		}
		stopped := false
		stop := func() {
			if stopped {
				return
			}
			stopped = true
			d.Stop()
			select {
			case <-d.Exited():
			case <-time.After(15 * time.Second):
				_ = d.cmd.Process.Kill()
				<-d.Exited()
				t.Error("packaged daemon did not drain on exit")
			}
		}
		t.Cleanup(stop)
		owner.Link = d.Link
		return owner, stop
	}
	account := func(owner *source.Owner, want string) {
		t.Helper()
		// Identity is the assertion. sessionExpired/passwordPending are the daemon's
		// own words for a device that joined by a code and has not typed the password
		// here yet (no local unlock verifier): recorded, not asserted.
		st, err := owner.AccountStatus(ctx)
		if err != nil || st.Username != want || st.RegistryMismatch != nil {
			t.Fatalf("account status did not match the expected isolated session: %+v (%v)", st, err)
		}
		if st.SessionExpired || st.PasswordPending {
			t.Logf("account %q: sessionExpired=%v passwordPending=%v", want, st.SessionExpired, st.PasswordPending)
		}
	}
	call := func(owner *source.Owner, channel string, arg any) json.RawMessage {
		t.Helper()
		var result struct {
			OK     bool            `json:"ok"`
			Reason string          `json:"reason"`
			Value  json.RawMessage `json:"value"`
		}
		raw, err := owner.AccountCall(ctx, channel, arg)
		if err != nil || json.Unmarshal(raw, &result) != nil {
			t.Fatalf("%s did not return an account result", channel)
		}
		if !result.OK {
			t.Fatalf("%s refused (%s)", channel, result.Reason)
		}
		return result.Value
	}
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		t.Fatal(err)
	}
	username := "qa-" + hex.EncodeToString(random[:4])
	password := "Qa1!" + hex.EncodeToString(random[4:])
	credentials := map[string]string{"username": username, "password": password, "name": "Packaged QA"}
	base := newBase()
	owner, stop := launch(base)
	account(owner, "")
	call(owner, "claim", credentials)
	account(owner, username)
	t.Log("fresh daemon signed out; registration landed in the local registry")

	folder := filepath.Join(base, "work")
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.CreateWorkspace(ctx, "QA Workspace", folder, ""); err != nil {
		t.Fatal(err)
	}
	checkWorkspace := func(owner *source.Owner) {
		t.Helper()
		workspaces, err := owner.Workspaces(ctx)
		if err != nil || !bytes.Contains(workspaces, []byte(`"QA Workspace"`)) {
			t.Fatal("the QA workspace is missing", err)
		}
	}
	checkWorkspace(owner)
	var pair struct{ Code string }
	if err := json.Unmarshal(call(owner, "joinCode", password), &pair); err != nil || pair.Code == "" {
		t.Fatal("no desktop pair code was minted")
	}
	second, stopSecond := launch(newBase())
	account(second, "")
	call(second, "join", map[string]string{"code": pair.Code, "name": "QA second device"})
	account(second, username)
	t.Log("second isolated device joined with a desktop pair code")

	// The rung a fresh device can type after the sign-out: recovery codes, kept
	// while this device still has its session.
	var codeAnswer struct {
		OK    bool     `json:"ok"`
		Value []string `json:"value"`
	}
	rawCodes, err := owner.AccountCall(ctx, "recoveryCodes")
	if err != nil || json.Unmarshal(rawCodes, &codeAnswer) != nil || !codeAnswer.OK || len(codeAnswer.Value) == 0 {
		t.Fatal("no recovery code was minted", err)
	}
	codes := codeAnswer.Value

	call(owner, "signOut", password)
	account(owner, "")
	account(second, username)
	// A fresh device meeting this account climbs the ladder (a second device was
	// just approved with a pair code, so the registry asks again).
	var ladder struct {
		OK     bool   `json:"ok"`
		Reason string `json:"reason"`
		Step   struct {
			Pending string `json:"pending"`
		} `json:"step"`
	}
	rawLadder, err := owner.AccountCall(ctx, "signIn", credentials)
	if err != nil || json.Unmarshal(rawLadder, &ladder) != nil || ladder.Reason != "second_factor" || ladder.Step.Pending == "" {
		t.Fatal("sign-in did not offer the ladder", err)
	}
	call(owner, "resumeCode", map[string]string{"pending": ladder.Step.Pending, "factor": "recovery", "code": codes[0]})
	// Back on this device. A recovery code leaves no local unlock verifier, so the
	// daemon reports sessionExpired/passwordPending until the password is typed
	// here: the account is what this step is about, and those two are noted.
	st, err := owner.AccountStatus(ctx)
	if err != nil || st.Username != username || st.RegistryMismatch != nil {
		t.Fatal("the account did not come back after the recovery code", st, err)
	}
	if st.SessionExpired || st.PasswordPending {
		t.Logf("after a recovery-code sign-in: sessionExpired=%v passwordPending=%v", st.SessionExpired, st.PasswordPending)
	}
	stopSecond()
	stop()
	owner, stop = launch(base)
	defer stop()
	account(owner, username)
	checkWorkspace(owner)
	t.Log("sign-out, sign-in and restart preserved the expected account and workspace")
}

func qaMobilePort(t *testing.T) int {
	t.Helper()
	for range 16 {
		a, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		port := a.Addr().(*net.TCPAddr).Port
		b, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port+4)))
		_ = a.Close()
		if err == nil {
			_ = b.Close()
			return port
		}
	}
	t.Fatal("no free pair of local QA ports")
	return 0
}
