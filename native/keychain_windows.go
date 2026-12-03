//go:build windows

package main

import (
	"errors"
	"fmt"

	"github.com/egoist/mygo"
)

// THE APP'S KEY ON WINDOWS (shell_secrets.go): a generic credential of the
// Credential Manager, through mygo.Secrets — target "<service>/<account>", user
// name the account, encrypted for this user by DPAPI — as the Mac's is a
// login-keychain item (keychain_darwin_cgo.go). Windows asks nothing: the store
// is the user's, as the DPAPI key Electron's safeStorage kept in Local State was.
//
// The service is the app's identifier (secretsService answers "" on Windows:
// mygo.Secrets' own default), so every build of the app shares one key and a
// `mygo dev` run (<identifier>.dev) keeps its own.

// keychainAPIRead is the credential's value, or an error saying why there is none.
func keychainAPIRead(service, account string) ([]byte, error) {
	v, err := mygo.Secrets.Service(service).Get(account)
	if errors.Is(err, mygo.ErrSecretNotFound) {
		return nil, errNoStoredKey
	}
	return v, err
}

// keychainAPIAdd keeps a NEW key: it writes only where the store says it has
// none. The sealer makes a key whenever a read fails, and CredWrite replaces
// what is there; a read that failed for another reason (the store busy, a
// profile still loading) must not cost every value sealed with the old key.
func keychainAPIAdd(service, account string, secret []byte) error {
	if len(secret) == 0 {
		return errors.New("nothing to keep")
	}
	switch _, err := mygo.Secrets.Service(service).Get(account); {
	case err == nil:
		return errors.New("the Credential Manager already holds a Cookrew key, which could not be read just now: kept as it is")
	case !errors.Is(err, mygo.ErrSecretNotFound):
		return fmt.Errorf("the Credential Manager could not be asked: %w", err)
	}
	return mygo.Secrets.Service(service).Set(account, secret)
}

// keychainAPIDelete removes the credential; a missing one is not an error.
func keychainAPIDelete(service, account string) error {
	return mygo.Secrets.Service(service).Delete(account)
}

var errNoStoredKey = errors.New("the Credential Manager has no Cookrew key")
