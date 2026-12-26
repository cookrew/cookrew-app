//go:build !js

package update

import (
	"context"
	"crypto/sha512"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Signer is what codesign says about a bundle: the seam tests stand in for.
type Signer interface {
	// Describe is `codesign -dvv`'s description (it writes it to stderr).
	Describe(ctx context.Context, bundle string) (string, error)
	// Requirement is the bundle's designated requirement, as `codesign -d -r-` gives it.
	Requirement(ctx context.Context, bundle string) (string, error)
	// Satisfies checks bundle, deeply and strictly, against the requirement req.
	Satisfies(ctx context.Context, bundle, req string) error
	// Info reads key from the bundle's Info.plist.
	Info(ctx context.Context, bundle, key string) (string, error)
}

// Installer installs a release over Bundle, the running app.
type Installer struct {
	// Bundle is the running app's .app ("" off a bundle: nothing installs).
	Bundle string
	Signer Signer
	// Get fetches a URL (the feed, the archive).
	Get func(ctx context.Context, url string) (io.ReadCloser, error)
	// Unzip unpacks a zip into dir (ditto keeps the bundle's signature intact).
	Unzip func(ctx context.Context, zip, dir string) error
	// Swap exchanges two paths atomically (renamex_np RENAME_SWAP).
	Swap func(a, b string) error
	// Relaunch opens Bundle again once pid has exited, and removes leftover.
	Relaunch func(pid int, bundle, leftover string) error
	// FirstRun starts a download that checked out once, before it is ready, so that
	// macOS looks at it then and not at the restart (FirstRunOf). nil: not done.
	FirstRun func(ctx context.Context, app string)
	Arch     string
	Releases string

	mu     sync.Mutex
	staged *staged
}

type staged struct {
	version string
	work    string // next to Bundle: <parent>/.Cookrew.app.update-*
	app     string // the verified bundle in work
}

// Running is the installer for this process: Bundle from the executable.
func Running() *Installer {
	exe, _ := os.Executable()
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	return &Installer{
		Bundle:   BundleOf(exe),
		Signer:   codesign{},
		Get:      httpGet,
		Unzip:    ditto,
		Swap:     swapPaths,
		Relaunch: RelaunchAfter,
		FirstRun: FirstRunOf(firstRunProgram),
		Arch:     runtime.GOARCH,
		Releases: Releases,
	}
}

// BundleOf is the .app an executable is in (Contents/MacOS/<exe>), or "".
func BundleOf(exe string) string {
	b := filepath.Dir(filepath.Dir(filepath.Dir(exe)))
	if filepath.Base(filepath.Dir(exe)) != "MacOS" || filepath.Base(filepath.Dir(filepath.Dir(exe))) != "Contents" || !strings.HasSuffix(b, ".app") {
		return ""
	}
	return b
}

// Supported is update-install.ts · canUpdateItself on a Mac: a bundle signed
// with a real identity (an Authority, a team), next to which this user can
// write. An ad hoc build, or one where the bundle cannot be replaced, stays on
// the release page.
func (in *Installer) Supported(ctx context.Context) bool {
	if in.Bundle == "" || runtime.GOOS != "darwin" {
		return false
	}
	d, err := in.Signer.Describe(ctx, in.Bundle)
	if err != nil || teamOf(d) == "" || !strings.Contains("\n"+d, "\nAuthority=") {
		return false
	}
	return writable(filepath.Dir(in.Bundle)) && writable(in.Bundle)
}

func writable(dir string) bool {
	f, err := os.CreateTemp(dir, ".cookrew-write-check-*")
	if err != nil {
		return false
	}
	f.Close()
	os.Remove(f.Name())
	return true
}

// teamOf is the TeamIdentifier of a codesign description, "" when none.
func teamOf(desc string) string {
	for _, line := range strings.Split(desc, "\n") {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), "TeamIdentifier="); ok && v != "not set" {
			return v
		}
	}
	return ""
}

// Fetch downloads version's archive, checks it and stages it next to Bundle,
// answering the version staged (update-check.ts · UpdateInstaller.fetch).
// What does not check out is removed and refused.
func (in *Installer) Fetch(ctx context.Context, version string) (string, error) {
	if !in.Supported(ctx) {
		return "", errors.New("update: this build does not install updates")
	}
	in.mu.Lock()
	if in.staged != nil && in.staged.version == version {
		in.mu.Unlock()
		return version, nil
	}
	in.mu.Unlock()
	base := strings.TrimSuffix(in.Releases, "/") + "/v" + version + "/"
	feedBody, err := in.Get(ctx, base+FeedName)
	if err != nil {
		return "", err
	}
	feed, err := ParseFeed(feedBody)
	feedBody.Close()
	if err != nil {
		return "", err
	}
	if feed.Version != version {
		return "", fmt.Errorf("update: the feed of v%s is for %s", version, feed.Version)
	}
	file, err := feed.Archive(in.Arch)
	if err != nil {
		return "", err
	}
	// Next to the bundle, so that the swap is a rename on one volume.
	work, err := os.MkdirTemp(filepath.Dir(in.Bundle), "."+filepath.Base(in.Bundle)+".update-")
	if err != nil {
		return "", fmt.Errorf("update: cannot write next to the app: %w", err)
	}
	keep := false
	defer func() {
		if !keep {
			os.RemoveAll(work)
		}
	}()
	zip := filepath.Join(work, "update.zip")
	if err := in.download(ctx, base+file.URL, file, zip); err != nil {
		return "", err
	}
	unpacked := filepath.Join(work, "app")
	if err := in.Unzip(ctx, zip, unpacked); err != nil {
		return "", fmt.Errorf("update: unpacking: %w", err)
	}
	os.Remove(zip)
	app, err := oneBundle(unpacked)
	if err != nil {
		return "", err
	}
	if err := in.check(ctx, app, version); err != nil {
		return "", err
	}
	// Only what checked out is run, and it is ready only once macOS has looked at it.
	if in.FirstRun != nil {
		in.FirstRun(ctx, app)
	}
	in.mu.Lock()
	if old := in.staged; old != nil {
		os.RemoveAll(old.work)
	}
	in.staged = &staged{version: version, work: work, app: app}
	in.mu.Unlock()
	keep = true
	return version, nil
}

func (in *Installer) download(ctx context.Context, url string, file File, path string) error {
	want, err := base64.StdEncoding.DecodeString(file.SHA512)
	if err != nil || len(want) != sha512.Size {
		return fmt.Errorf("update: the feed's sha512 for %s is not one", file.URL)
	}
	body, err := in.Get(ctx, url)
	if err != nil {
		return err
	}
	defer body.Close()
	out, err := os.Create(path)
	if err != nil {
		return err
	}
	defer out.Close()
	h := sha512.New()
	n, err := io.Copy(io.MultiWriter(out, h), io.LimitReader(body, MaxArchive+1))
	if err != nil {
		return fmt.Errorf("update: downloading %s: %w", file.URL, err)
	}
	if n > MaxArchive || file.Size > 0 && n != file.Size {
		return fmt.Errorf("update: %s is %d bytes, the feed says %d", file.URL, n, file.Size)
	}
	if got := h.Sum(nil); string(got) != string(want) {
		return fmt.Errorf("update: %s does not match the feed's sha512", file.URL)
	}
	return out.Close()
}

func oneBundle(dir string) (string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", err
	}
	var apps []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "__MACOSX") || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		if !e.IsDir() || !strings.HasSuffix(e.Name(), ".app") {
			return "", fmt.Errorf("update: the archive holds %q, not only an app", e.Name())
		}
		apps = append(apps, filepath.Join(dir, e.Name()))
	}
	if len(apps) != 1 {
		return "", fmt.Errorf("update: the archive holds %d apps", len(apps))
	}
	return apps[0], nil
}

// check is Squirrel.Mac's: the download satisfies the running bundle's
// designated requirement, is the same app (identifier) and the version the
// feed said. The requirement names the team alone, so the identifier is
// checked here as well.
func (in *Installer) check(ctx context.Context, app, version string) error {
	req, err := in.Signer.Requirement(ctx, in.Bundle)
	if err != nil || strings.TrimSpace(req) == "" {
		return fmt.Errorf("update: the running app has no designated requirement: %v", err)
	}
	if err := in.Signer.Satisfies(ctx, app, req); err != nil {
		return fmt.Errorf("update: the download is not signed as this app is: %w", err)
	}
	mine, err := in.Signer.Describe(ctx, in.Bundle)
	if err != nil {
		return err
	}
	theirs, err := in.Signer.Describe(ctx, app)
	if err != nil {
		return err
	}
	if t := teamOf(mine); t == "" || teamOf(theirs) != t {
		return fmt.Errorf("update: the download is signed by team %q, this app by %q", teamOf(theirs), t)
	}
	id, err := in.Signer.Info(ctx, in.Bundle, "CFBundleIdentifier")
	if err != nil {
		return err
	}
	if got, err := in.Signer.Info(ctx, app, "CFBundleIdentifier"); err != nil || got != id {
		return fmt.Errorf("update: the download is %q, not %q", got, id)
	}
	if got, err := in.Signer.Info(ctx, app, "CFBundleShortVersionString"); err != nil || got != version {
		return fmt.Errorf("update: the download is version %q, not %s", got, version)
	}
	return nil
}

// firstRunProgram is the program of a bundle that is started once after its download
// checked out: the daemon's runtime (core/daemon · RuntimeName; a test reads it there).
const firstRunProgram = "Contents/MacOS/cookrewd"

// firstRunLimit ends a first run that does not go by itself.
var firstRunLimit = 20 * time.Second

// FirstRunOf answers an Installer's FirstRun: program, a path inside the bundle, is
// started once, as a node, to say its version, and what it says is dropped.
//
// macOS looks at a bundle the first time one of its programs runs, and holds that
// program's first instruction until it has: Gatekeeper asks for a notarization
// ticket over the network and, for a build that has none, scans the bundle (1.3 to
// 1.4 s on 0.8.358, at the restart of every update). What it found stays with the
// files, which the swap renames, so a bundle looked at here is not held when it
// starts after the restart (from the app's start to its daemon's: 1,685 ms on a
// fresh copy, 96 ms on one whose runtime had said its version).
//
// The program has to say its version and go in every release: the daemon's runtime
// is a node (ELECTRON_RUN_AS_NODE makes the Electron some bundles carry one). The
// app's own program is not such a program: with any argument it is a second launch.
//
// It gets nothing of this process's environment, and nothing depends on how it
// ends: a program that is missing, fails, or stays (it is ended after firstRunLimit)
// leaves the download as ready as it was.
func FirstRunOf(program string) func(ctx context.Context, app string) {
	return func(ctx context.Context, app string) {
		ctx, cancel := context.WithTimeout(ctx, firstRunLimit)
		defer cancel()
		cmd := exec.CommandContext(ctx, filepath.Join(app, filepath.FromSlash(program)), "--version")
		cmd.Env = []string{"ELECTRON_RUN_AS_NODE=1"}
		cmd.WaitDelay = time.Second
		_ = cmd.Run()
	}
}

// Ready is the version staged, "" when none.
func (in *Installer) Ready() string {
	in.mu.Lock()
	defer in.mu.Unlock()
	if in.staged == nil {
		return ""
	}
	return in.staged.version
}

// Install swaps the staged bundle in for the running one and has the app
// opened again once this process has exited; the caller quits then. The
// swap is one rename: the old bundle, still mapped by this process, waits in
// the work directory until the relaunch removes it.
func (in *Installer) Install() error {
	in.mu.Lock()
	s := in.staged
	in.mu.Unlock()
	if s == nil {
		return errors.New("update: nothing is ready to install")
	}
	if err := in.Swap(s.app, in.Bundle); err != nil {
		return fmt.Errorf("update: swapping the app: %w", err)
	}
	in.mu.Lock()
	in.staged = nil
	in.mu.Unlock()
	if err := in.Relaunch(os.Getpid(), in.Bundle, s.work); err != nil {
		return fmt.Errorf("update: installed, but cannot start it again: %w", err)
	}
	return nil
}

// ── the real tools ───────────────────────────────────────────────────────

type codesign struct{}

func run(ctx context.Context, name string, args ...string) (stdout, stderr string, err error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	var o, e strings.Builder
	cmd.Stdout, cmd.Stderr = &o, &e
	err = cmd.Run()
	if err != nil {
		err = fmt.Errorf("%s: %w: %s", filepath.Base(name), err, strings.TrimSpace(e.String()))
	}
	return o.String(), e.String(), err
}

func (codesign) Describe(ctx context.Context, bundle string) (string, error) {
	_, e, err := run(ctx, "/usr/bin/codesign", "-dvv", bundle)
	return e, err
}

func (codesign) Requirement(ctx context.Context, bundle string) (string, error) {
	o, e, err := run(ctx, "/usr/bin/codesign", "-d", "-r-", bundle)
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(o+"\n"+e, "\n") {
		// "# designated => …" when codesign made the requirement up (an ad hoc build).
		if v, ok := strings.CutPrefix(strings.TrimPrefix(strings.TrimSpace(line), "# "), "designated => "); ok {
			return v, nil
		}
	}
	return "", errors.New("codesign gave no designated requirement")
}

func (codesign) Satisfies(ctx context.Context, bundle, req string) error {
	_, _, err := run(ctx, "/usr/bin/codesign", "--verify", "--deep", "--strict", "-R="+req, bundle)
	return err
}

func (codesign) Info(ctx context.Context, bundle, key string) (string, error) {
	o, _, err := run(ctx, "/usr/bin/plutil", "-extract", key, "raw", "-o", "-", filepath.Join(bundle, "Contents", "Info.plist"))
	return strings.TrimSpace(o), err
}

func ditto(ctx context.Context, zip, dir string) error {
	_, _, err := run(ctx, "/usr/bin/ditto", "-x", "-k", zip, dir)
	return err
}

// keepAwake holds the Mac awake across a relaunch, for relaunchAwake seconds. A variable: a
// test cannot see a power assertion, so it names a program of its own.
var keepAwake = "/usr/bin/caffeinate"

// relaunchAwake covers the app's exit, the open and the new daemon's start, with room.
const relaunchAwake = "120"

// RelaunchAfter opens bundle with Launch Services once pid has exited (as
// MyGo's installAfterExit does), then removes leftover (the old bundle of an
// update; "" for none): an update's restart, and app.relaunch's.
//
// THE MAC IS HELD AWAKE ACROSS IT. The daemon holds the Mac awake for as long as it lives
// (electron-shim.ts · powerSaveBlocker, a caffeinate bound to its life), so from the old
// daemon's end to the new one's start nobody holds it. On a desk nobody was at, a Mac with
// the usual energy settings went to idle sleep after 4 of 100 such restarts (2026-12-20 to
// 27, restarts for an update made by a script outside the app; they were that Mac's only
// idle sleeps of the week), within 45 s of the app's end, and the new daemon's own hold,
// taken 2 s after the old one's end, did not call the sleep off: every agent stood still
// until somebody woke the Mac. The hold here is asked for while the old app still runs, so
// no moment is without one
// (postmortem/2026-12-23-the-mac-went-to-sleep-after-an-update-and-every-agent-stopped.md).
func RelaunchAfter(pid int, bundle, leftover string) error {
	const script = `pid=$1 app=$2 old=$3 awake=$4 hold=$5
trap '' HUP
"$awake" -i -t "$hold" >/dev/null 2>&1 &
while kill -0 "$pid" 2>/dev/null; do sleep 0.1; done
if [ -n "$old" ]; then rm -rf "$old"; fi
exec /usr/bin/open "$app"`
	cmd := exec.Command("/bin/sh", "-c", script, "cookrew-update", strconv.Itoa(pid), bundle, leftover, keepAwake, relaunchAwake)
	cmd.SysProcAttr = detached()
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

var client = &http.Client{Timeout: 30 * time.Minute}

func httpGet(ctx context.Context, url string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Cookrew-update")
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("update: %s answered %d", url, res.StatusCode)
	}
	return res.Body, nil
}
