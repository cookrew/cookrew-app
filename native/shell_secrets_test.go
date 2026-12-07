//go:build darwin || windows

package main

import (
	"encoding/base64"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"testing"
)

// THE APP'S KEY IN THE KEYCHAIN (shell_secrets.go), or on Windows in the
// Credential Manager (keychain_windows.go): the same tests, the same sealer.
// Each test names its own item (COOKREW_SECRETS_SERVICE), so nothing here
// touches the app's.
func secretService(t *testing.T) string {
	t.Helper()
	service := "dev.cookrew.p9.secrets-test." + strings.ReplaceAll(t.Name(), "/", ".")
	t.Setenv("COOKREW_SECRETS_SERVICE", service)
	t.Cleanup(func() {
		// The item this test made, and nothing else.
		if runtime.GOOS == "windows" {
			keychainAPIDelete(service, secretsAccount)
			return
		}
		exec.Command("/usr/bin/security", "delete-generic-password", "-s", service, "-a", secretsAccount).Run()
	})
	return service
}

func freshSealer() *sealer { return &sealer{} }

func TestSealRoundTrip(t *testing.T) {
	secretService(t)
	s := freshSealer()
	if !s.Available() {
		t.Skip("this shell cannot use the login keychain")
	}
	for _, plain := range []string{"sk-live-中文 🙂", "", "a"} {
		sealed, err := s.Seal(plain)
		if err != nil {
			t.Fatalf("seal %q: %v", plain, err)
		}
		if sealed == plain || !strings.Contains(sealed, "=") && sealed != "" {
			t.Fatalf("sealed %q looks like the value", sealed)
		}
		opened, err := s.Unseal(sealed)
		if err != nil || opened != plain {
			t.Fatalf("open %q: %q %v", plain, opened, err)
		}
	}
}

// A value sealed with another key, a value cut short, and noise are refused
// with words — never opened to something that looks like a secret.
func TestUnsealRefuses(t *testing.T) {
	secretService(t)
	s := freshSealer()
	if !s.Available() {
		t.Skip("this shell cannot use the login keychain")
	}
	good, err := s.Seal("real")
	if err != nil {
		t.Fatal(err)
	}
	// Flip a byte of the sealed bytes (not of their base64 text, which can turn
	// into a character base64 refuses): the tag fails, and nothing is returned.
	box, err := base64.StdEncoding.DecodeString(good)
	if err != nil {
		t.Fatal(err)
	}
	box[len(box)/2] ^= 0x01
	if _, err := s.Unseal(base64.StdEncoding.EncodeToString(box)); err == nil || !strings.Contains(err.Error(), "another key") {
		t.Fatalf("a tampered value: %v", err)
	}
	for _, bad := range []string{"", "AAAA", "not base64!", "c2hvcnQ="} {
		if _, err := s.Unseal(bad); err == nil {
			t.Fatalf("%q was opened", bad)
		}
	}
}

// THE KEY IS THE KEYCHAIN'S, NOT THE PROCESS'S: one process seals, another
// opens, and the second seals a third value the first opens.
func TestSecretsAcrossProcesses(t *testing.T) {
	service := secretService(t)
	if !freshSealer().Available() {
		t.Skip("this shell cannot use the login keychain")
	}
	if os.Getenv("COOKREW_SECRETS_CHILD") == "1" {
		t.Skip("the child does its work in TestSecretsChild")
	}
	child := exec.Command(os.Args[0], "-test.run=^TestSecretsChild$", "-test.v")
	child.Env = append(os.Environ(), "COOKREW_SECRETS_SERVICE="+service, "COOKREW_SECRETS_CHILD=1", "COOKREW_SECRETS_CHILD_SEALED="+mustSeal(t, "from-the-first-process"))
	out, err := child.CombinedOutput()
	if err != nil {
		t.Fatalf("the second process: %v\n%s", err, out)
	}
	// It opened what this process sealed, and sealed its own for the next line.
	// t.Logf's lines come with the file and line in front.
	field := func(prefix string) string {
		for _, l := range strings.Split(string(out), "\n") {
			if at := strings.Index(l, prefix); at >= 0 {
				return strings.TrimSpace(l[at+len(prefix):])
			}
		}
		return ""
	}
	line := field("child opened: ")
	if line != "from-the-first-process" {
		t.Fatalf("the second process opened %q\n%s", line, out)
	}
	theirs := field("child sealed: ")
	if theirs == "" {
		t.Fatalf("the second process sealed nothing\n%s", out)
	}
	opened, err := freshSealer().Unseal(theirs)
	if err != nil || opened != "from-the-second-process" {
		t.Fatalf("this process opened its %q: %q %v", theirs, opened, err)
	}
}

// TestSecretsChild is the second process of TestSecretsAcrossProcesses, never a test of its own.
func TestSecretsChild(t *testing.T) {
	if os.Getenv("COOKREW_SECRETS_CHILD") != "1" {
		t.Skip("only the second process of TestSecretsAcrossProcesses")
	}
	s := freshSealer()
	if !s.Available() {
		t.Fatal("the second process cannot reach the key the first made")
	}
	opened, err := s.Unseal(os.Getenv("COOKREW_SECRETS_CHILD_SEALED"))
	if err != nil {
		t.Fatalf("opening the first process's value: %v", err)
	}
	t.Logf("child opened: %s", opened)
	sealed, err := s.Seal("from-the-second-process")
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("child sealed: %s", sealed)
}

func mustSeal(t *testing.T, plain string) string {
	t.Helper()
	sealed, err := freshSealer().Seal(plain)
	if err != nil {
		t.Fatalf("seal %q: %v", plain, err)
	}
	return sealed
}

// A keychain that answers nothing leaves the app unsealed, not broken: what an
// ad hoc copy in a sandbox with no login keychain has.
func TestNoKeychainDegrades(t *testing.T) {
	t.Setenv("COOKREW_SECRETS_SERVICE", "dev.cookrew.p9.secrets-test.absent")
	read, add := keychainReadFn, keychainAddFn
	keychainReadFn = func(string, string) ([]byte, error) { return nil, errors.New("the keychain is not there") }
	keychainAddFn = func(string, string, []byte) error { return errors.New("the keychain is not there") }
	t.Cleanup(func() { keychainReadFn, keychainAddFn = read, add })
	s := &sealer{}
	if s.Available() {
		t.Fatal("a sealer whose keychain answers nothing is available")
	}
	if _, err := s.Seal("x"); err == nil {
		t.Fatal("a sealer with no key sealed")
	}
	if _, err := s.Unseal("AAAA"); err == nil {
		t.Fatal("a sealer with no key opened")
	}
}

// Two processes making the key at once: the second takes the first's.
func TestKeyMadeElsewhereIsTaken(t *testing.T) {
	t.Setenv("COOKREW_SECRETS_SERVICE", "dev.cookrew.p9.secrets-test.race")
	read, add := keychainReadFn, keychainAddFn
	t.Cleanup(func() { keychainReadFn, keychainAddFn = read, add })
	theirs := make([]byte, 32)
	for i := range theirs {
		theirs[i] = 7
	}
	reads := 0
	keychainReadFn = func(string, string) ([]byte, error) {
		reads++
		if reads == 1 {
			return nil, errNoStoredKey
		}
		return theirs, nil
	}
	keychainAddFn = func(string, string, []byte) error { return errKeychainItemExists }
	s := &sealer{}
	key, err := s.keyBytes()
	if err != nil || string(key) != string(theirs) {
		t.Fatalf("key %v, %v", key, err)
	}
	// Read once and kept: the keychain is not asked again.
	if _, err := s.keyBytes(); err != nil || reads != 2 {
		t.Fatalf("reads %d, %v", reads, err)
	}
}

// A NEW KEY ONLY WHERE THERE IS NONE. The sealer used to make and write a key
// whenever a read failed — a locked keychain, a prompt the person declined — and
// the write replaces the key every sealed value needs (and asks again). 0.7.4 is
// the first shipped build to read the key at all: at every start.
func TestAFailedReadNeverWritesANewKey(t *testing.T) {
	t.Setenv("COOKREW_SECRETS_SERVICE", "dev.cookrew.p10.secrets-test.declined")
	read, add := keychainReadFn, keychainAddFn
	t.Cleanup(func() { keychainReadFn, keychainAddFn = read, add })
	wrote := 0
	keychainAddFn = func(string, string, []byte) error { wrote++; return nil }
	keychainReadFn = func(string, string) ([]byte, error) {
		return nil, errors.New("the keychain answered -128") // the prompt, declined
	}
	s := &sealer{}
	if s.Available() || wrote != 0 {
		t.Fatalf("a declined read: available %v, a new key written %d time(s)", s.Available(), wrote)
	}
	// None stored: a key is made, once, and kept.
	keychainReadFn = func(string, string) ([]byte, error) { return nil, errNoStoredKey }
	var kept []byte
	keychainAddFn = func(_, _ string, key []byte) error { wrote++; kept = key; return nil }
	s = &sealer{}
	if !s.Available() || wrote != 1 || len(kept) != 32 {
		t.Fatalf("no key stored: available %v, written %d, %d bytes", s.Available(), wrote, len(kept))
	}
}
