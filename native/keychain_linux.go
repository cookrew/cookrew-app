//go:build linux

package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"github.com/egoist/mygo"
)

// THE APP'S KEY ON LINUX: the Secret Service (GNOME Keyring, KWallet, KeePassXC…)
// through mygo.Secrets, which is libsecret with keytar's schema.
//
// Where there is no Secret Service (no session bus, or nothing on it answers
// org.freedesktop.secrets, as in a headless sandbox), there is no key, and the
// daemon's secrets store keeps its 0600 files as it did under Electron, whose
// Linux build refused Chromium's fallback key (secrets-seal.ts · electronSealer
// and basic_text). A key file beside the values would be no wall, so none is made.
//
// "Not found" is weaker here than the Mac's errSecItemNotFound: a locked collection
// whose unlock prompt was dismissed, or a closed KeePassXC database, also reads as
// nothing. So a new key is never made while values sealed with a key are stored
// (sealedValuesIn): that "nothing" is a key the store did not give, not a first run.

// secretStore is the store the key is read from and written to; tests swap it.
var secretStore = func(service string) linuxSecrets { return mygo.Secrets.Service(linuxService(service)) }

// linuxSecrets is the slice of mygo.SecretsModule this uses.
type linuxSecrets interface {
	Get(key string) ([]byte, error)
	Set(key string, value []byte) error
	Delete(key string) error
}

// linuxService is the Secret Service's service for secretsService's answer. With no
// bundle to name it, that answer is the name every build shares ("Cookrew"); here the
// build's own identifier says it instead (mygo.Secrets' default), so the release
// (dev.cookrew.app) and a dev build (dev.cookrew.native) keep keys of their own.
func linuxService(service string) string {
	if service == "Cookrew" {
		return ""
	}
	return service
}

// errSealedWithoutKey refuses a new key over values that need the old one.
var errSealedWithoutKey = errors.New("secrets sealed with Cookrew's key are stored, but the keyring gave no key: unlock the keyring and start Cookrew again (no new key is made over them)")

// keychainAPIRead is the key, or errNoStoredKey when the store has none.
func keychainAPIRead(service, account string) ([]byte, error) {
	raw, err := secretStore(service).Get(account)
	if errors.Is(err, mygo.ErrSecretNotFound) {
		return nil, errNoStoredKey
	}
	return raw, err
}

// keychainAPIAdd makes the item, and never replaces one that is there: the
// Secret Service's store replaces on write, so it is read first. A key replaced
// is every value sealed with it lost.
func keychainAPIAdd(service, account string, key []byte) error {
	if home, _ := sealedHome.Load().(string); home != "" && sealedValuesIn(filepath.Join(home, "secrets")) {
		return errSealedWithoutKey
	}
	store := secretStore(service)
	switch _, err := store.Get(account); {
	case err == nil:
		return errKeychainItemExists
	case !errors.Is(err, mygo.ErrSecretNotFound):
		return err
	}
	return store.Set(account, key)
}

// keychainAPIDelete removes the item; a missing one is not an error.
func keychainAPIDelete(service, account string) error {
	return secretStore(service).Delete(account)
}

// sealedValuesIn says dir (the daemon's secrets/, secrets-store.ts) holds a value
// sealed with a key: a record whose "sealed" is set. Unreadable files count as none.
func sealedValuesIn(dir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	for _, e := range entries {
		if !e.Type().IsRegular() {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		var record struct {
			Sealed string `json:"sealed"`
		}
		if json.Unmarshal(raw, &record) == nil && record.Sealed != "" {
			return true
		}
	}
	return false
}
