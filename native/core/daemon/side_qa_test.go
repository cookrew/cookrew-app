//go:build darwin

package daemon

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// THE SIDE COPY, CHECKED THE WAY IT WILL BE USED (P8, for P9's question to the owner:
// can a MyGo instance run beside the Electron app on another account).
//
//	cookrew # local registry, --dev, its own data dir
//	COOKREW_QA_SIDE_APP="/tmp/p8side/Cookrew MyGo.app" \
//	COOKREW_QA_REGISTRY=http://127.0.0.1:8790 \
//	COOKREW_QA_SIDE_BASE="$HOME/Library/Application Support/cookrew-side" \
//	go test ./core/daemon -run TestSideCopyQA -v
//
// It drives the bundle's own daemon (its app.asar's cookrewd, with Bundle.Side's
// isolation) over the owner link: register an account on the local registry, sign in,
// read the status, and check where everything landed:
//
//	base/cookrew/account.json      the side copy's own account (COOKREW_HOME)
//	~/.cookrew/account.json        the app in use's, byte for byte unchanged
//
// A bundle is refused unless it is a side copy that declares no URL scheme.
func TestSideCopyQA(t *testing.T) {
	app := os.Getenv("COOKREW_QA_SIDE_APP")
	if app == "" {
		t.Skip("set COOKREW_QA_SIDE_APP to an unpacked Cookrew MyGo.app")
	}
	app, err := filepath.EvalSymlinks(app)
	if err != nil {
		t.Fatal(err)
	}
	info := filepath.Join(app, "Contents", "Info.plist")
	id := plistValue(t, info, "CFBundleIdentifier")
	if id != "dev.cookrew.app.side" {
		t.Fatalf("identifier %q: not a side copy", id)
	}
	if v := plistValue(t, info, "CFBundleURLTypes"); v != "" {
		t.Fatalf("the side copy declares a URL scheme (%s): it would take the app in use's links", v)
	}
	exe := filepath.Join(app, "Contents", "MacOS", plistValue(t, info, "CFBundleExecutable"))
	b, ok := BundleOf(exe)
	if !ok {
		t.Fatalf("%s is not a bundle the daemon can be found in", exe)
	}

	base := os.Getenv("COOKREW_QA_SIDE_BASE")
	if base == "" {
		base = t.TempDir()
	}
	// The second device's folder too, made now: the run's folders are what its end looks
	// for, in anything still alive (qa_leftovers_test.go), before the daemons start.
	secondBase := t.TempDir()
	// The app in use's herdr session is guarded after the leftovers are gone (registered
	// first, so it runs last): nothing of this run may have written there.
	var herdrSeen func() map[int]string
	watchOwnerHerdr(t, func() map[int]string { return herdrSeen() })
	herdrSeen = watchLeftovers(t, base, secondBase)
	opts, err := b.Side(base)
	if err != nil {
		t.Fatal(err)
	}
	if err := sideEnvs(opts.Env, base); err != nil {
		t.Fatal(err)
	}
	origin, closeReg := sideRegistry(t)
	defer closeReg()
	opts.Env = append(opts.Env, "COOKREW_REGISTRY="+origin)
	var logs bytes.Buffer
	opts.Stdout, opts.Stderr = &logs, &logs
	opts.OnEvent = ignoreEvent

	before := stateFingerprints(t)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer stopAndWait(t, d)
	owner := source.NewOwner()
	owner.Link = d.Link

	// A fresh name every run: the registry keeps what it is given.
	username := "qa" + strings.ToLower(hex.EncodeToString(randBytes(3)))
	password := "qa-pass-" + hex.EncodeToString(randBytes(4))
	call := func(channel string, args ...any) (json.RawMessage, error) {
		c, stop := context.WithTimeout(ctx, 30*time.Second)
		defer stop()
		return owner.AccountCall(c, channel, args...)
	}
	t.Logf("registering %s on %s", username, origin)
	claimed, err := call("claim", map[string]string{"username": username, "password": password})
	if err != nil {
		t.Fatalf("claim: %v\n%s", err, logs.String())
	}
	t.Logf("claim → %s", oneLine(claimed))
	// Signing in again is a second device on the same account (signOut revokes this
	// one, which the registry refuses for the last device): a fresh side base, the
	// same name and password, its own session.
	secondOpts, err := b.Side(secondBase)
	if err != nil {
		t.Fatal(err)
	}
	secondOpts.Env = append(secondOpts.Env, "COOKREW_REGISTRY="+origin)
	secondLogs := &bytes.Buffer{}
	secondOpts.Stdout, secondOpts.Stderr = secondLogs, secondLogs
	secondOpts.OnEvent = ignoreEvent
	second, err := Launch(secondOpts)
	if err != nil {
		t.Fatal(err)
	}
	defer stopAndWait(t, second)
	other := source.NewOwner()
	other.Link = second.Link
	otherCall := func(channel string, args ...any) (json.RawMessage, error) {
		c, stop := context.WithTimeout(ctx, 30*time.Second)
		defer stop()
		return other.AccountCall(c, channel, args...)
	}
	// The ladder a second device climbs: the password, then a step the first device's
	// signed-in session can answer — here a recovery code it mints.
	var codes struct {
		OK    bool     `json:"ok"`
		Value []string `json:"value"`
	}
	rawCodes, err := call("recoveryCodes")
	if err != nil || json.Unmarshal(rawCodes, &codes) != nil || !codes.OK || len(codes.Value) == 0 {
		t.Fatalf("no recovery code was minted: %v %s", err, oneLine(rawCodes))
	}
	var ladder struct {
		OK     bool   `json:"ok"`
		Reason string `json:"reason"`
		Step   struct {
			Pending string `json:"pending"`
		} `json:"step"`
	}
	rawLadder, err := otherCall("signIn", map[string]string{"username": username, "password": password})
	if err != nil || json.Unmarshal(rawLadder, &ladder) != nil || ladder.Reason != "second_factor" || ladder.Step.Pending == "" {
		t.Fatalf("sign-in did not offer the ladder: %v %s", err, oneLine(rawLadder))
	}
	t.Logf("a second device meets the ladder: %s", oneLine(rawLadder))
	rawResumed, err := otherCall("resumeCode", map[string]string{"pending": ladder.Step.Pending, "factor": "recovery", "code": codes.Value[0]})
	if err != nil {
		t.Fatalf("resumeCode: %v %s", err, secondLogs.String())
	}
	t.Logf("resumeCode → %s", oneLine(rawResumed))
	if st, err := other.AccountStatus(ctx); err != nil || st.Username != username {
		t.Fatalf("the second device is not @%s: %+v (%v)", username, st, err)
	}
	t.Logf("the second device is @%s, its own state root: %s", username, filepath.Join(secondBase, "cookrew", "account.json"))
	if _, err := os.Stat(filepath.Join(secondBase, "cookrew", "account.json")); err != nil {
		t.Errorf("the second device's account is not in its own state root: %v", err)
	}

	status, err := owner.AccountStatus(ctx)
	if err != nil {
		t.Fatalf("status: %v", err)
	}
	s := mustJSON(status)
	if !strings.Contains(s, username) {
		t.Fatalf("status does not name %s: %s", username, s)
	}

	own := filepath.Join(base, "cookrew", "account.json")
	if _, err := os.Stat(own); err != nil {
		t.Fatalf("the account is not in the side copy's own state root (%s): %v", own, err)
	}
	t.Logf("the side copy's account: %s", own)
	after := stateFingerprints(t)
	for path, sum := range before {
		if after[path] != sum {
			t.Errorf("the app in use's %s changed: %s → %s", path, short(sum), short(after[path]))
		} else {
			t.Logf("app in use untouched: %s", path)
		}
	}
	t.Logf("status: %s", oneLine([]byte(s)))
}

// sideEnvs checks the isolation Bundle.Side promises, by its environment.
func sideEnvs(env []string, base string) error {
	got := map[string]string{}
	for _, kv := range env {
		if k, v, ok := strings.Cut(kv, "="); ok {
			got[k] = v
		}
	}
	want := map[string]string{
		"COOKREW_HOME":              filepath.Join(base, "cookrew"),
		"COOKREW_MULTIPLEXER":       "direct",
		"HERDR_SOCKET_PATH":         filepath.Join(base, "herdr", "cookrew.sock"),
		"COOKREW_MOBILE_PORT":       "8649",
		"COOKREW_MOBILE_HTTPS_PORT": "8653",
	}
	for k, v := range want {
		if got[k] != v {
			return fmt.Errorf("%s = %q, want %q", k, got[k], v)
		}
	}
	if got["COOKREWD_USER_DATA"] != "" {
		return fmt.Errorf("COOKREWD_USER_DATA set in the base environment; Bundle.Side sets it itself")
	}
	return nil
}

// stateFingerprints is the app in use's own state, as it stands: what the side copy may
// not touch. Read through HOME so a test HOME is respected.
func stateFingerprints(t *testing.T) map[string]string {
	t.Helper()
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, name := range []string{"account.json", "machine-keys.json", "agents.json", "skin.json", "launch-settings.json"} {
		path := filepath.Join(home, ".cookrew", name)
		b, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		sum := sha256.Sum256(b)
		out[path] = hex.EncodeToString(sum[:])
	}
	if len(out) == 0 {
		t.Log("the app in use has no state under ~/.cookrew to compare (a test HOME?)")
	}
	return out
}

// sideRegistry is the QA registry: COOKREW_QA_REGISTRY when one is already running, else
// native/packaging/qa-side-registry.ts built and started here (a real registry, password
// only, on loopback, with a database of its own).
func sideRegistry(t *testing.T) (string, func()) {
	t.Helper()
	if r := os.Getenv("COOKREW_QA_REGISTRY"); r != "" {
		return r, func() {}
	}
	repo, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	fixture := filepath.Join(dir, "registry.cjs")
	build := exec.Command(filepath.Join(repo, "node_modules", ".bin", "esbuild"), "native/packaging/qa-side-registry.ts", "--bundle", "--platform=node", "--outfile="+fixture)
	build.Dir = repo
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build the QA registry: %v\n%s", err, out)
	}
	reg := exec.Command("node", fixture, filepath.Join(dir, "registry"))
	reg.Env = []string{"HOME=" + dir, "PATH=" + DaemonPath}
	pipe, err := reg.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	var errs bytes.Buffer
	reg.Stderr = &errs
	if err := reg.Start(); err != nil {
		t.Fatal(err)
	}
	line, err := bufio.NewReader(pipe).ReadString('\n')
	if err != nil {
		_ = reg.Process.Kill()
		t.Fatalf("the QA registry did not announce itself: %v %s", err, errs.String())
	}
	return strings.TrimSpace(line), func() { _ = reg.Process.Kill(); _ = reg.Wait() }
}

func plistValue(t *testing.T, info, key string) string {
	t.Helper()
	out, err := exec.Command("/usr/bin/plutil", "-extract", key, "raw", "-o", "-", info).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func ignoreEvent(string, []any) {}

func randBytes(n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte(time.Now().UnixNano() >> (i * 3))
	}
	return b
}

func oneLine(b []byte) string {
	s := strings.Join(strings.Fields(string(b)), " ")
	if len(s) > 300 {
		s = s[:300] + "…"
	}
	return s
}

func short(s string) string {
	if len(s) > 12 {
		return s[:12]
	}
	return s
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// stopAndWait drops a daemon's leash and waits for it to be gone: until then it still
// writes into its userData (the quit's drain, and the compile cache a bundle's boot.mjs
// keeps there), which the test's TempDir cleanup removes. The drain is bounded at 15 s.
func stopAndWait(t *testing.T, d *Daemon) {
	t.Helper()
	d.Stop()
	select {
	case <-d.Exited():
	case <-time.After(30 * time.Second):
		t.Error("cookrewd did not exit within 30 s of its leash dropping")
		_ = d.cmd.Process.Kill()
		<-d.Exited()
	}
}
