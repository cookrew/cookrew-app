//go:build darwin && !cgo

package main

import "errors"

// A build without cgo cannot reach the Keychain API, and the `security` tool
// prompts on every read (keychain_darwin_cgo.go says why): it seals nothing.

var errNoKeychain = errors.New("this build has no keychain access")

func keychainAPIRead(string, string) ([]byte, error) { return nil, errNoKeychain }
func keychainAPIAdd(string, string, []byte) error    { return errNoKeychain }
func keychainAPIDelete(string, string) error         { return nil }
