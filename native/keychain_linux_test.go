//go:build linux

package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
)

// fakeSecrets is a Secret Service: a map, or a store that is not there.
type fakeSecrets struct {
	items  map[string][]byte
	err    error // every call fails so (no session bus, no service)
	writes int
}

func (f *fakeSecrets) Get(key string) ([]byte, error) {
	if f.err != nil {
		return nil, f.err
	}
	v, ok := f.items[key]
	if !ok {
		return nil, mygo.ErrSecretNotFound
	}
	return v, nil
}

func (f *fakeSecrets) Set(key string, value []byte) error {
	if f.err != nil {
		return f.err
	}
	f.writes++
	f.items[key] = value
	return nil
}

func (f *fakeSecrets) Delete(key string) error {
	delete(f.items, key)
	return nil
}

func withStore(t *testing.T, f *fakeSecrets) {
	t.Helper()
	was := secretStore
	secretStore = func(string) linuxSecrets { return f }
	t.Cleanup(func() { secretStore = was })
}

// "None" is the one answer a new key may follow; a key that is there is never written over.
func TestLinuxKeychainNeverReplacesTheKey(t *testing.T) {
	f := &fakeSecrets{items: map[string][]byte{}}
	withStore(t, f)
	if _, err := keychainAPIRead("Cookrew", secretsAccount); !errors.Is(err, errNoStoredKey) {
		t.Fatalf("an empty store reads as %v, want errNoStoredKey", err)
	}
	first := []byte("0123456789abcdef0123456789abcdef")
	if err := keychainAPIAdd("Cookrew", secretsAccount, first); err != nil {
		t.Fatal(err)
	}
	if err := keychainAPIAdd("Cookrew", secretsAccount, []byte("another key, which must not land")); !errors.Is(err, errKeychainItemExists) {
		t.Fatalf("a second add answered %v, want errKeychainItemExists", err)
	}
	if got, err := keychainAPIRead("Cookrew", secretsAccount); err != nil || string(got) != string(first) || f.writes != 1 {
		t.Fatalf("the key read back %q %v after %d writes", got, err, f.writes)
	}
}

// No Secret Service (a headless sandbox): no key, and no key written anywhere else.
func TestLinuxKeychainWithoutAStoreHasNoKey(t *testing.T) {
	unsupported := errors.Join(errors.New("mygo: secrets: no Secret Service"), errors.ErrUnsupported)
	f := &fakeSecrets{items: map[string][]byte{}, err: unsupported}
	withStore(t, f)
	appSealer = &sealer{}
	t.Cleanup(func() { appSealer = &sealer{} })
	if appSealer.Available() {
		t.Fatal("a sealer with no store says it is available")
	}
	if _, err := keychainAPIRead("Cookrew", secretsAccount); errors.Is(err, errNoStoredKey) {
		t.Fatal("no store read as an empty one: a key would be made and lost at the next start")
	}
	if f.writes != 0 {
		t.Fatalf("%d writes to a store that is not there", f.writes)
	}
}

// A store that reads "nothing" while sealed values are kept (a locked collection whose
// prompt was dismissed): no new key over them, and nothing written.
func TestLinuxKeychainRefusesANewKeyOverSealedValues(t *testing.T) {
	f := &fakeSecrets{items: map[string][]byte{}}
	withStore(t, f)
	home := t.TempDir()
	// A string either way: an atomic.Value takes no nil back.
	was, _ := sealedHome.Load().(string)
	sealedHome.Store(home)
	t.Cleanup(func() { sealedHome.Store(was) })
	dir := filepath.Join(home, "secrets")
	os.MkdirAll(dir, 0o700)
	// A value kept in the clear (no keyring when it was written) does not hold a key back.
	os.WriteFile(filepath.Join(dir, "plain"), []byte(`{"value":"x","served":false}`), 0o600)
	os.WriteFile(filepath.Join(dir, "broken"), []byte(`{not json`), 0o600)
	if err := keychainAPIAdd("Cookrew", secretsAccount, []byte("0123456789abcdef0123456789abcdef")); err != nil {
		t.Fatalf("no sealed value, and the first key was refused: %v", err)
	}
	delete(f.items, secretsAccount)
	f.writes = 0
	os.WriteFile(filepath.Join(dir, "github-token"), []byte(`{"sealed":"bm9wZQ==","served":false}`), 0o600)
	if err := keychainAPIAdd("Cookrew", secretsAccount, []byte("a new key that would orphan them")); !errors.Is(err, errSealedWithoutKey) {
		t.Fatalf("a new key over sealed values answered %v", err)
	}
	if f.writes != 0 {
		t.Fatalf("%d writes over sealed values", f.writes)
	}
}

// With no bundle to name it, the key is kept under the build's own identifier.
func TestLinuxServiceIsTheBuildsOwn(t *testing.T) {
	if linuxService("Cookrew") != "" {
		t.Fatal("the generic name went to the Secret Service, shared by every build")
	}
	if linuxService("dev.cookrew.app.side") != "dev.cookrew.app.side" {
		t.Fatal("a named service was renamed")
	}
}
