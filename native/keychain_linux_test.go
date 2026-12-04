//go:build linux

package main

import (
	"errors"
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
