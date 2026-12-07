//go:build !js

package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// THE ELECTRON BUILD'S VALUES, OPENED ONCE AND SEALED AGAIN (secrets_legacy.go).

// chromiumSeal is what Electron's safeStorage wrote on a Mac: "v10", then
// AES-128-CBC under PBKDF2-SHA1(password, "saltysalt", 1003), IV of 16 spaces.
func chromiumSeal(t *testing.T, password, plain string) string {
	t.Helper()
	key, err := legacyKeyOf([]byte(password))
	if err != nil {
		t.Fatal(err)
	}
	block, _ := aes.NewCipher(key)
	pad := aes.BlockSize - len(plain)%aes.BlockSize
	body := append([]byte(plain), bytes.Repeat([]byte{byte(pad)}, pad)...)
	out := make([]byte, len(body))
	cipher.NewCBCEncrypter(block, bytes.Repeat([]byte{' '}, aes.BlockSize)).CryptBlocks(out, body)
	return base64.StdEncoding.EncodeToString(append([]byte("v10"), out...))
}

// gcmSealer is the app's format with a key of the test's own: no keychain.
type gcmSealer struct{ aead cipher.AEAD }

func newGCMSealer(t *testing.T) *gcmSealer {
	t.Helper()
	key := make([]byte, 32)
	rand.Read(key)
	block, _ := aes.NewCipher(key)
	aead, _ := cipher.NewGCM(block)
	return &gcmSealer{aead}
}

func (g *gcmSealer) Seal(plain string) (string, error) {
	nonce := make([]byte, g.aead.NonceSize())
	rand.Read(nonce)
	return base64.StdEncoding.EncodeToString(g.aead.Seal(nonce, nonce, []byte(plain), nil)), nil
}

func (g *gcmSealer) Unseal(sealed string) (string, error) {
	box, err := base64.StdEncoding.DecodeString(sealed)
	if err != nil || len(box) < g.aead.NonceSize() {
		return "", errors.New("not sealed")
	}
	plain, err := g.aead.Open(nil, box[:g.aead.NonceSize()], box[g.aead.NonceSize():], nil)
	return string(plain), err
}

func writeSecret(t *testing.T, dir, name string, record map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(record)
	if err := os.WriteFile(filepath.Join(dir, name), raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

func readRecord(t *testing.T, dir, name string) map[string]any {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		t.Fatal(err)
	}
	var record map[string]any
	if err := json.Unmarshal(raw, &record); err != nil {
		t.Fatal(err)
	}
	return record
}

func TestLegacySecretsSealedAgain(t *testing.T) {
	dir := t.TempDir()
	const password = "pZ3xq8Lw0aVbN2r6TtYc1g=="
	writeSecret(t, dir, "bot-token", map[string]any{
		"sealed": chromiumSeal(t, password, "cookrew-secret:bot-token\nsk-live-中文 🙂"), "served": true, "createdAt": 11, "updatedAt": 22,
	})
	// Opened by the wrong key's noise, or sealed into another file: never written as a value.
	writeSecret(t, dir, "moved", map[string]any{"sealed": chromiumSeal(t, password, "cookrew-secret:other\nx"), "createdAt": 1, "updatedAt": 1})
	movedBefore, _ := os.ReadFile(filepath.Join(dir, "moved"))
	// Already the app's: left byte for byte.
	app := newGCMSealer(t)
	current, _ := app.Seal("cookrew-secret:fresh\nnew")
	writeSecret(t, dir, "fresh", map[string]any{"sealed": current, "createdAt": 5, "updatedAt": 5})
	freshBefore, _ := os.ReadFile(filepath.Join(dir, "fresh"))
	os.WriteFile(filepath.Join(dir, "not-json"), []byte("opaque"), 0o600)

	asked := 0
	got := recoverLegacySecrets(dir, app, func() ([]byte, error) {
		asked++
		return []byte(password), nil
	})

	if asked != 1 {
		t.Fatalf("the old key is asked for once, asked %d", asked)
	}
	if strings.Join(got.Sealed, ",") != "bot-token" || strings.Join(got.Failed, ",") != "moved" {
		t.Fatalf("sealed %v failed %v", got.Sealed, got.Failed)
	}
	record := readRecord(t, dir, "bot-token")
	plain, err := app.Unseal(record["sealed"].(string))
	if err != nil || plain != "cookrew-secret:bot-token\nsk-live-中文 🙂" {
		t.Fatalf("resealed value opens to %q, %v", plain, err)
	}
	if record["served"] != true || record["createdAt"] != float64(11) || record["updatedAt"] != float64(22) {
		t.Fatalf("the record's facts changed: %v", record)
	}
	// Windows has no POSIX bits: os.Stat says 0o666 for any writable file there.
	if info, _ := os.Stat(filepath.Join(dir, "bot-token")); runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}
	if after, _ := os.ReadFile(filepath.Join(dir, "moved")); !bytes.Equal(after, movedBefore) {
		t.Fatal("a value that did not prove its name was rewritten")
	}
	if after, _ := os.ReadFile(filepath.Join(dir, "fresh")); !bytes.Equal(after, freshBefore) {
		t.Fatal("a value already under the app's key was touched")
	}
	if leftovers, _ := filepath.Glob(filepath.Join(dir, "*.tmp")); len(leftovers) != 0 {
		t.Fatalf("tmp files left: %v", leftovers)
	}

	// A second launch finds nothing old: the keychain is not asked again.
	again := recoverLegacySecrets(dir, app, func() ([]byte, error) {
		asked++
		return []byte(password), nil
	})
	if asked != 1 || len(again.Sealed) != 0 {
		t.Fatalf("second run asked %d, sealed %v", asked, again.Sealed)
	}
}

func TestLegacySecretsLeftWhenTheOldKeyIsNotThere(t *testing.T) {
	dir := t.TempDir()
	writeSecret(t, dir, "kept", map[string]any{"sealed": chromiumSeal(t, "gone", "cookrew-secret:kept\nv"), "createdAt": 1, "updatedAt": 1})
	before, _ := os.ReadFile(filepath.Join(dir, "kept"))
	got := recoverLegacySecrets(dir, newGCMSealer(t), func() ([]byte, error) { return nil, errNoStoredKey })
	if len(got.Sealed) != 0 || got.Err == nil {
		t.Fatalf("got %+v", got)
	}
	if after, _ := os.ReadFile(filepath.Join(dir, "kept")); !bytes.Equal(after, before) {
		t.Fatal("the file changed with no key to open it")
	}
}

func TestLegacySecretsNeverAskWithNothingOld(t *testing.T) {
	dir := t.TempDir()
	got := recoverLegacySecrets(filepath.Join(dir, "missing"), newGCMSealer(t), func() ([]byte, error) {
		t.Fatal("asked the keychain with nothing to open")
		return nil, nil
	})
	if got.Err != nil || len(got.Sealed)+len(got.Failed) != 0 {
		t.Fatalf("got %+v", got)
	}
}

func TestLegacyOpenRefusesBadPadding(t *testing.T) {
	key, _ := legacyKeyOf([]byte("pw"))
	if _, err := openLegacy(key, append([]byte("v10"), make([]byte, 16)...)); err == nil {
		t.Fatal("zero block opened")
	}
	if _, err := openLegacy(key, []byte("v11xxxxxxxxxxxxxxxx")); err == nil {
		t.Fatal("another version opened")
	}
}

// The app's sealer failing (a keychain locked at launch) notes nothing: next launch tries again.
func TestLegacySecretsRetriedWhenTheAppCannotSeal(t *testing.T) {
	dir := t.TempDir()
	writeSecret(t, dir, "later", map[string]any{"sealed": chromiumSeal(t, "pw", "cookrew-secret:later\nv"), "createdAt": 1, "updatedAt": 1})
	got := recoverLegacySecrets(dir, failingSealer{}, func() ([]byte, error) { return []byte("pw"), nil })
	if strings.Join(got.Failed, ",") != "later" {
		t.Fatalf("got %+v", got)
	}
	app := newGCMSealer(t)
	again := recoverLegacySecrets(dir, app, func() ([]byte, error) { return []byte("pw"), nil })
	if strings.Join(again.Sealed, ",") != "later" {
		t.Fatalf("not tried again: %+v", again)
	}
}

type failingSealer struct{}

func (failingSealer) Seal(string) (string, error)   { return "", errors.New("the keychain is locked") }
func (failingSealer) Unseal(string) (string, error) { return "", errors.New("the keychain is locked") }
