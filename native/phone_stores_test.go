package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// phoneFolders is an app's folders as Android gives them, with the stores an older version wrote.
func phoneFolders(t *testing.T, old map[string]string) (from, to string) {
	t.Helper()
	files := filepath.Join(t.TempDir(), "files")
	from, to = filepath.Join(files, "Cookrew"), noBackupFolder(files)
	if err := os.MkdirAll(from, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, words := range old {
		if err := os.WriteFile(filepath.Join(from, name), []byte(words), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return from, to
}

func readsAs(t *testing.T, file, want string) {
	t.Helper()
	if raw, err := os.ReadFile(file); err != nil || string(raw) != want {
		t.Fatalf("%s holds %q (%v), want %q", filepath.Base(file), raw, err, want)
	}
}

func namesIn(t *testing.T, dir string) (names []string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

func isGone(t *testing.T, file string) {
	t.Helper()
	if _, err := os.Lstat(file); !os.IsNotExist(err) {
		t.Fatalf("%s is still there (%v)", filepath.Base(file), err)
	}
}

func TestPhoneStoresLieWhereNoBackupTakesThem(t *testing.T) {
	t.Run("the folder is Android's own, beside files", func(t *testing.T) {
		root := t.TempDir()
		if got, want := noBackupFolder(filepath.Join(root, "files")), filepath.Join(root, "no_backup", "Cookrew"); got != want {
			t.Fatalf("%q, want %q", got, want)
		}
		if got := noBackupFolder(filepath.Join(root, ".config")); got != "" {
			t.Fatalf("a folder that is not an app's files has %q beside it", got)
		}
	})

	t.Run("a new install writes there", func(t *testing.T) {
		from, to := phoneFolders(t, nil)
		at, said := settlePhoneStores(from, to)
		if len(said) != 0 {
			t.Fatalf("said %q", said)
		}
		kv := &fileKV{file: at["kept.json"]}
		if err := kv.Set("k", "v"); err != nil {
			t.Fatal(err)
		}
		readsAs(t, filepath.Join(to, "kept.json"), `{"k":"v"}`)
		isGone(t, filepath.Join(from, "kept.json"))
	})

	t.Run("an update moves what is there, and it reads as before", func(t *testing.T) {
		old := map[string]string{"kept.json": `{"k":"v"}`, "pending.json": `{}`, "device-v2.json": `{"d":1}`,
			"kept.json.tmp": "half a write", "trace.log": "steps"}
		from, to := phoneFolders(t, old)
		at, said := settlePhoneStores(from, to)
		if len(said) != 0 {
			t.Fatalf("said %q", said)
		}
		for _, name := range phoneStoreFiles {
			if at[name] != filepath.Join(to, name) {
				t.Fatalf("%s stands at %q", name, at[name])
			}
			readsAs(t, at[name], old[name])
			isGone(t, filepath.Join(from, name))
		}
		isGone(t, filepath.Join(from, "kept.json.tmp"))
		readsAs(t, filepath.Join(from, "trace.log"), "steps") // no secret, and not a store
		if v, ok := (&fileKV{file: at["kept.json"]}).Get("k"); !ok || v != "v" {
			t.Fatalf("the store reads %q (%v)", v, ok)
		}
		// A write lands beside the store, its temporary file included: the old folder holds no secret again.
		kv := &fileKV{file: at["kept.json"]}
		if err := kv.Set("k", "v"); err != nil {
			t.Fatal(err)
		}
		if left := namesIn(t, from); len(left) != 1 || left[0] != "trace.log" {
			t.Fatalf("the old folder holds %q", left)
		}
		if there := namesIn(t, to); len(there) != len(phoneStoreFiles) {
			t.Fatalf("the new folder holds %q", there)
		}
		// The next start finds it done.
		again, said := settlePhoneStores(from, to)
		if len(said) != 0 || again["kept.json"] != at["kept.json"] {
			t.Fatalf("the second start: %q, said %q", again["kept.json"], said)
		}
		readsAs(t, at["kept.json"], old["kept.json"])
	})

	t.Run("where both are the moved one is the store and the old is gone", func(t *testing.T) {
		from, to := phoneFolders(t, map[string]string{"kept.json": "old", "device-v2.json": "old key"})
		if err := os.MkdirAll(to, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(to, "kept.json"), []byte("new"), 0o600); err != nil {
			t.Fatal(err)
		}
		at, said := settlePhoneStores(from, to)
		if len(said) != 0 {
			t.Fatalf("said %q", said)
		}
		readsAs(t, at["kept.json"], "new")
		readsAs(t, at["device-v2.json"], "old key")
		isGone(t, filepath.Join(from, "kept.json"))
	})

	t.Run("a folder that cannot be made leaves every key where it is", func(t *testing.T) {
		old := map[string]string{"kept.json": "secret words", "device-v2.json": "secret key"}
		from, to := phoneFolders(t, old)
		// A file stands where the folder would.
		if err := os.WriteFile(filepath.Dir(to), nil, 0o600); err != nil {
			t.Fatal(err)
		}
		at, said := settlePhoneStores(from, to)
		for name, words := range old {
			if at[name] != filepath.Join(from, name) {
				t.Fatalf("%s stands at %q", name, at[name])
			}
			readsAs(t, at[name], words)
		}
		saysOnlyKinds(t, said, from, "secret")
	})

	t.Run("a store that cannot move stays where it is", func(t *testing.T) {
		if runtime.GOOS == "windows" || os.Geteuid() == 0 {
			t.Skip("a folder's mode stops nobody here")
		}
		from, to := phoneFolders(t, map[string]string{"kept.json": `{"k":"words"}`})
		if err := os.MkdirAll(to, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(to, 0o500); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(to, 0o700) })
		at, said := settlePhoneStores(from, to)
		if at["kept.json"] != filepath.Join(from, "kept.json") {
			t.Fatalf("kept.json stands at %q", at["kept.json"])
		}
		// Still signed in: the store is the one it was, and takes a write.
		kv := &fileKV{file: at["kept.json"]}
		if v, ok := kv.Get("k"); !ok || v != "words" {
			t.Fatalf("the store reads %q (%v)", v, ok)
		}
		saysOnlyKinds(t, said, from, "words")
		// The next start, when it may, moves it.
		if err := os.Chmod(to, 0o700); err != nil {
			t.Fatal(err)
		}
		again, said := settlePhoneStores(from, to)
		if len(said) != 0 || again["kept.json"] != filepath.Join(to, "kept.json") {
			t.Fatalf("the next start: %q, said %q", again["kept.json"], said)
		}
		readsAs(t, again["kept.json"], `{"k":"words"}`)
	})

	t.Run("an old copy that cannot be removed is said, and the moved one is the store", func(t *testing.T) {
		from, to := phoneFolders(t, nil)
		if err := os.MkdirAll(filepath.Join(from, "kept.json", "x"), 0o700); err != nil { // a folder with something in it
			t.Fatal(err)
		}
		if err := os.MkdirAll(to, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(to, "kept.json"), []byte("words"), 0o600); err != nil {
			t.Fatal(err)
		}
		at, said := settlePhoneStores(from, to)
		readsAs(t, at["kept.json"], "words")
		saysOnlyKinds(t, said, from, "words")
	})

	t.Run("with no such folder the stores stay", func(t *testing.T) {
		from, _ := phoneFolders(t, map[string]string{"kept.json": "words"})
		at, said := settlePhoneStores(from, "")
		readsAs(t, at["kept.json"], "words")
		saysOnlyKinds(t, said, from, "words")
	})
}

// saysOnlyKinds checks that something was said, with no path and no value in it.
func saysOnlyKinds(t *testing.T, said []string, path, value string) {
	t.Helper()
	if len(said) == 0 {
		t.Fatal("nothing was said")
	}
	for _, line := range said {
		if strings.Contains(line, path) || strings.Contains(line, value) || strings.ContainsAny(line, `/\`) {
			t.Fatalf("said %q", line)
		}
	}
}
