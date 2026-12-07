//go:build !js

package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/cookrew/cookrew-app/native/app"
)

// THE APP'S KEY, IN THE LOGIN KEYCHAIN (core/shell · Seal/Unseal).
//
// Electron's safeStorage kept one key in the keychain, under an item whose ACL
// named the Electron binary; a MyGo bundle is another code identity, so the
// values it sealed do not open with this key. The installed app opens them
// once with that old item and seals them again (secrets_legacy.go); one that
// does not prove itself is entered again by the owner. This is the new sealer: 32 random bytes, made once
// and kept in a login-keychain item of our own, and AES-GCM — authenticated,
// unlike safeStorage's AES-CBC, so a wrong key or a tampered file fails plainly
// instead of opening to noise.
//
// The item is created with -T <this executable>, so later reads by this app do
// not stop at a keychain prompt; `security` from a shell still does, which is
// the same wall the old scheme had.

const secretsAccount = "secrets"

// secretsService is the keychain item's service: this app's bundle identifier,
// else its name. A side bundle (dev.cookrew.app.side) gets its own key, and so
// its own secrets, as its own userData and workspace are its own.
func secretsService() string {
	// Tests (and a side build with its own wish) may name the item; the app never sets it.
	if named := os.Getenv("COOKREW_SECRETS_SERVICE"); named != "" {
		return named
	}
	// Windows keeps the key in the Credential Manager (keychain_windows.go), whose
	// mygo.Secrets names it by the app's identifier when given no service.
	if runtime.GOOS == "windows" {
		return ""
	}
	exe, err := os.Executable()
	if err == nil {
		if id := plistIdentifier(filepath.Join(bundleDir(exe), "Contents", "Info.plist")); id != "" {
			return id
		}
	}
	return "Cookrew"
}

// bundleDir is the .app an executable is in ("" when it is not in one).
func bundleDir(exe string) string {
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	dir := filepath.Dir(filepath.Dir(filepath.Dir(exe)))
	if strings.HasSuffix(dir, ".app") {
		return dir
	}
	return ""
}

// sealer is the app's AES-GCM sealer, its key read from the keychain once.
type sealer struct {
	mu    sync.Mutex
	raw   []byte
	aead  cipher.AEAD
	err   error
	tried bool
}

var appSealer = &sealer{}

// Seal encrypts plain, answering base64 of nonce‖ciphertext.
func (s *sealer) Seal(plain string) (string, error) {
	aead, err := s.open()
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	box := aead.Seal(nonce, nonce, []byte(plain), nil)
	return base64.StdEncoding.EncodeToString(box), nil
}

// Unseal opens base64 of nonce‖ciphertext; anything else is refused, never guessed at.
func (s *sealer) Unseal(sealed string) (string, error) {
	aead, err := s.open()
	if err != nil {
		return "", err
	}
	box, err := base64.StdEncoding.DecodeString(sealed)
	if err != nil || len(box) < aead.NonceSize()+aead.Overhead() {
		return "", errors.New("this value was not sealed by Cookrew")
	}
	plain, err := aead.Open(nil, box[:aead.NonceSize()], box[aead.NonceSize():], nil)
	if err != nil {
		return "", errors.New("this value was sealed with another key: it was stored by an older Cookrew, or another account's")
	}
	return string(plain), nil
}

// Available says the key is there (or can be made): the keychain answered.
func (s *sealer) Available() bool {
	_, err := s.open()
	return err == nil
}

func (s *sealer) open() (cipher.AEAD, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.aead != nil || s.err != nil {
		return s.aead, s.err
	}
	key, err := s.key()
	if err != nil {
		// Kept: a keychain that is locked now may be unlocked later, and a
		// second attempt every call would prompt every call.
		s.err = err
		log.Printf("cookrew: no secrets key: %v", err)
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		s.err = err
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		s.err = err
		return nil, err
	}
	s.aead, s.raw = aead, key
	return aead, nil
}

// keyBytes is the 32 bytes in the keychain, made on first use; read once, as open does.
func (s *sealer) keyBytes() ([]byte, error) {
	if _, err := s.open(); err != nil {
		return nil, err
	}
	return s.raw, nil
}

// errKeychainItemExists is the store's "already there" on an add: never replaced, read instead.
var errKeychainItemExists = errors.New("the keychain already has that item")

// key is the 32 bytes in the keychain, made and stored when there is no item.
// Any other answer (a prompt denied, a locked keychain) is an error and never a
// new key: a key replaced is every value sealed with it lost for good.
func (s *sealer) key() ([]byte, error) {
	service := secretsService()
	raw, err := keychainReadFn(service, secretsAccount)
	switch {
	case err == nil:
		if len(raw) != 32 {
			return nil, errors.New("the keychain's Cookrew key is not a 32-byte key")
		}
		return raw, nil
	case !errors.Is(err, errNoStoredKey):
		// The store said something other than "none" (locked, a prompt declined, busy):
		// a key written now would replace the one the sealed values need, and ask again.
		return nil, err
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	if err := keychainAddFn(service, secretsAccount, key); err != nil {
		if !errors.Is(err, errKeychainItemExists) {
			return nil, err
		}
		// Another process made it first: theirs is the key.
		raw, err := keychainReadFn(service, secretsAccount)
		if err != nil {
			return nil, err
		}
		if len(raw) != 32 {
			return nil, errors.New("the keychain's Cookrew key is not a 32-byte key")
		}
		return raw, nil
	}
	return key, nil
}

// errNoStoredKey is the store's plain "none": the one answer a new key may follow.
var errNoStoredKey = errors.New("no Cookrew key is stored yet")

// sealedHome is the daemon's COOKREW_HOME, once its options are known (connect): its
// secrets/ holds the values the key seals.
var sealedHome atomic.Value

// The keychain, as the sealer reaches it: the app's own API calls
// (keychain_darwin_cgo.go), swapped by tests to refuse.
var (
	keychainReadFn = keychainAPIRead
	keychainAddFn  = keychainAPIAdd
)

// SecretsKey is the key itself, base64: what the daemon's safeStorage needs to
// seal and open values synchronously (its own calls are not promises), the same
// bytes and the same format this file seals with.
func (n *nShell) SecretsKey() (string, error) {
	key, err := appSealer.keyBytes()
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(key), nil
}

// shellSealer is the app's sealer, off a browser page: a page has no keychain.
func shellSealer() app.Sealer { return appSealer }
