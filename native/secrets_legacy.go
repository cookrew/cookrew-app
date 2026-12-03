//go:build !js

package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/pbkdf2"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// THE ELECTRON BUILD'S SECRETS, OPENED ONCE AND SEALED AGAIN (12-03).
//
// Electron's safeStorage sealed every value in ~/.cookrew/secrets under a key
// it kept in the login keychain as "cookrew Safe Storage". The MyGo app seals
// with a key of its own (shell_secrets.go), so those values read as "stored by
// an older Cookrew". The old item is still in the keychain: this opens each
// old value with it, proves it by the name sealed inside it
// (secrets-store.ts · sealedText), seals it again with the app's key, checks
// the new copy opens, and swaps the file. A value never leaves this process,
// and the keychain is asked only when an old value is there to open.

// legacyKeychainItems are where Electron kept its password: "<app name> Safe
// Storage" / "<app name> Key". The packaged Electron build's name was "cookrew".
var legacyKeychainItems = [][2]string{
	{"cookrew Safe Storage", "cookrew Key"},
	{"Cookrew Safe Storage", "Cookrew Key"},
}

var secretNamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

// legacyVersion is Chromium's prefix for a value sealed with the keychain's password on a Mac.
var legacyVersion = []byte("v10")

// legacyKeyOf is Chromium's key on a Mac (os_crypt_mac): PBKDF2-SHA1 of the keychain's password.
func legacyKeyOf(password []byte) ([]byte, error) {
	return pbkdf2.Key(sha1.New, string(password), []byte("saltysalt"), 1003, 16)
}

// openLegacy opens a "v10" value: AES-128-CBC, an IV of 16 spaces, PKCS#7.
// CBC has no tag, so a wrong key may open to noise: the caller checks the name inside.
func openLegacy(key, box []byte) (string, error) {
	body, ok := bytes.CutPrefix(box, legacyVersion)
	if !ok || len(body) == 0 || len(body)%aes.BlockSize != 0 {
		return "", errors.New("not a value Electron sealed")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	out := make([]byte, len(body))
	cipher.NewCBCDecrypter(block, bytes.Repeat([]byte{' '}, aes.BlockSize)).CryptBlocks(out, body)
	pad := int(out[len(out)-1])
	if pad == 0 || pad > aes.BlockSize || !bytes.Equal(out[len(out)-pad:], bytes.Repeat([]byte{byte(pad)}, pad)) {
		return "", errors.New("did not open: another key")
	}
	return string(out[:len(out)-pad]), nil
}

// errNotProven is an old value the old key does not open to this secret.
var errNotProven = errors.New("the old key does not open it")

// secretSealer is the app's sealer as this needs it (appSealer; a test's own key).
type secretSealer interface {
	Seal(plain string) (string, error)
	Unseal(sealed string) (string, error)
}

type legacyResult struct {
	Sealed []string
	Failed []string
	Err    error
}

// legacyBoxOf is the old value a secret file holds, or nil when it holds none.
func legacyBoxOf(raw []byte) (map[string]any, []byte) {
	var record map[string]any
	if json.Unmarshal(raw, &record) != nil {
		return nil, nil
	}
	sealed, _ := record["sealed"].(string)
	box, err := base64.StdEncoding.DecodeString(sealed)
	if err != nil || !bytes.HasPrefix(box, legacyVersion) {
		return nil, nil
	}
	return record, box
}

// legacyTriedFile lists the old values the old key did not open, as name and
// a digest of the sealed text: not tried again (no keychain ask each launch for them), until
// the file says something else. A leading dot: never a secret's name.
const legacyTriedFile = ".legacy-tried.json"

// triedMark is a digest of the sealed text: the file stays the only copy of it.
func triedMark(record map[string]any) string {
	sealed, _ := record["sealed"].(string)
	sum := sha256.Sum256([]byte(sealed))
	return hex.EncodeToString(sum[:])
}

func readLegacyTried(dir string) map[string]string {
	tried := map[string]string{}
	if raw, err := os.ReadFile(filepath.Join(dir, legacyTriedFile)); err == nil {
		_ = json.Unmarshal(raw, &tried)
	}
	return tried
}

// recoverLegacySecrets seals again every old value in dir it can prove; the rest stay as they were.
func recoverLegacySecrets(dir string, app secretSealer, password func() ([]byte, error)) legacyResult {
	var result legacyResult
	entries, err := os.ReadDir(dir)
	if err != nil {
		return result
	}
	tried := readLegacyTried(dir)
	var names []string
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !secretNamePattern.MatchString(entry.Name()) {
			continue
		}
		if raw, err := os.ReadFile(filepath.Join(dir, entry.Name())); err == nil {
			if record, box := legacyBoxOf(raw); box != nil && tried[entry.Name()] != triedMark(record) {
				names = append(names, entry.Name())
			}
		}
	}
	if len(names) == 0 {
		return result
	}
	sort.Strings(names)
	pw, err := password()
	if err != nil {
		result.Err = err
		return result
	}
	key, err := legacyKeyOf(pw)
	if err != nil {
		result.Err = err
		return result
	}
	for _, name := range names {
		if err := resealLegacy(dir, name, key, app); err != nil {
			result.Failed = append(result.Failed, name)
			// Only a value the old key does not open is noted: a sealer that
			// failed, or a file written meanwhile, is tried again next launch.
			if !errors.Is(err, errNotProven) {
				continue
			}
			if raw, err := os.ReadFile(filepath.Join(dir, name)); err == nil {
				if record, box := legacyBoxOf(raw); box != nil {
					tried[name] = triedMark(record)
				}
			}
			continue
		}
		result.Sealed = append(result.Sealed, name)
		delete(tried, name)
	}
	if out, err := json.Marshal(tried); err == nil {
		_ = os.WriteFile(filepath.Join(dir, legacyTriedFile), out, 0o600)
	}
	return result
}

// resealLegacy swaps one file, only once its new copy has opened back to the same text.
func resealLegacy(dir, name string, key []byte, app secretSealer) error {
	file := filepath.Join(dir, name)
	before, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	record, box := legacyBoxOf(before)
	if box == nil {
		return errors.New("no longer an old value")
	}
	plain, err := openLegacy(key, box)
	if err != nil {
		return fmt.Errorf("%w: %v", errNotProven, err)
	}
	if !strings.HasPrefix(plain, "cookrew-secret:"+name+"\n") {
		return fmt.Errorf("%w: it did not open to this secret", errNotProven)
	}
	sealed, err := app.Seal(plain)
	if err != nil {
		return err
	}
	if back, err := app.Unseal(sealed); err != nil || back != plain {
		return errors.New("did not open back")
	}
	record["sealed"] = sealed
	out, err := json.Marshal(record)
	if err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.%d.tmp", file, os.Getpid())
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, werr := f.Write(out)
	serr := f.Sync()
	cerr := f.Close()
	if err := errors.Join(werr, serr, cerr); err != nil {
		os.Remove(tmp)
		return err
	}
	// The owner may have entered it again meanwhile: theirs wins.
	if now, err := os.ReadFile(file); err != nil || !bytes.Equal(now, before) {
		os.Remove(tmp)
		return errors.New("changed while it was opened")
	}
	if err := os.Rename(tmp, file); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

// legacyPassword is Electron's keychain password, from the first item that is there.
func legacyPassword() ([]byte, error) {
	for _, item := range legacyKeychainItems {
		pw, err := keychainReadFn(item[0], item[1])
		if errors.Is(err, errNoKeychainItem) {
			continue
		}
		return pw, err
	}
	return nil, errNoKeychainItem
}

// recoverLegacySecretsIn runs the recovery for the daemon whose home is cookrewHome; names only in the log.
func recoverLegacySecretsIn(cookrewHome string) {
	got := recoverLegacySecrets(filepath.Join(cookrewHome, "secrets"), appSealer, legacyPassword)
	if got.Err != nil {
		log.Printf("cookrew: old secrets left as they were: %v", got.Err)
	}
	if len(got.Sealed) > 0 {
		log.Printf("cookrew: old secrets sealed with the app's key: %s", strings.Join(got.Sealed, ", "))
	}
	if len(got.Failed) > 0 {
		log.Printf("cookrew: old secrets that did not open: %s", strings.Join(got.Failed, ", "))
	}
}
