//go:build linux

package main

import (
	"errors"

	"github.com/egoist/mygo"
)

// THE APP'S KEY ON LINUX: the Secret Service (GNOME Keyring, KWallet, KeePassXC…)
// through mygo.Secrets, which is libsecret with keytar's schema.
//
// Where there is no Secret Service (no session bus, or nothing on it answers
// org.freedesktop.secrets, as in a headless sandbox), there is no key, and the
// daemon's secrets store says it is unavailable. That is what the Electron app
// did on Linux too: Chromium's fallback there is a key written in its source
// ("basic_text"), and secrets-seal.ts · electronSealer refused it. A key file
// beside the values would be the same wall again, so none is made.

// secretStore is the store the key is read from and written to; tests swap it.
var secretStore = func(service string) linuxSecrets { return mygo.Secrets.Service(service) }

// linuxSecrets is the slice of mygo.SecretsModule this uses.
type linuxSecrets interface {
	Get(key string) ([]byte, error)
	Set(key string, value []byte) error
	Delete(key string) error
}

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
