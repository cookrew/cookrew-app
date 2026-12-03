//go:build windows

package main

import (
	"bytes"
	"errors"
	"testing"

	"github.com/egoist/mygo"
)

// The key is a credential of the Credential Manager, under the service the
// sealer names: what another build of the app (or the next run) reads back.
func TestTheKeyIsACredential(t *testing.T) {
	service := secretService(t)
	s := freshSealer()
	if !s.Available() {
		t.Fatal("the Credential Manager gave no key")
	}
	stored, err := mygo.Secrets.Service(service).Get(secretsAccount)
	if err != nil || len(stored) != 32 {
		t.Fatalf("the credential %s/%s: %d bytes, %v", service, secretsAccount, len(stored), err)
	}
	key, err := s.keyBytes()
	if err != nil || !bytes.Equal(key, stored) {
		t.Fatalf("the sealer's key is not the stored one: %v", err)
	}
}

// A key already there is never written over: a read that failed for another
// reason must not cost the values the old key sealed.
func TestAKeyIsNeverReplaced(t *testing.T) {
	service := secretService(t)
	old := bytes.Repeat([]byte{7}, 32)
	if err := mygo.Secrets.Service(service).Set(secretsAccount, old); err != nil {
		t.Fatal(err)
	}
	if err := keychainAPIAdd(service, secretsAccount, bytes.Repeat([]byte{9}, 32)); err == nil {
		t.Fatal("a second key replaced the first")
	}
	if got, _ := mygo.Secrets.Service(service).Get(secretsAccount); !bytes.Equal(got, old) {
		t.Fatalf("the stored key changed: % x", got)
	}
	// With none stored, a read says so plainly, and the add keeps the new one.
	if err := keychainAPIDelete(service, secretsAccount); err != nil {
		t.Fatal(err)
	}
	if _, err := keychainAPIRead(service, secretsAccount); !errors.Is(err, errNoStoredKey) {
		t.Fatalf("an absent key reads as %v", err)
	}
	if err := keychainAPIAdd(service, secretsAccount, old); err != nil {
		t.Fatal(err)
	}
}
