package app

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// What came from a machine is read by nobody else of this computer, in a folder an older version
// left open too.
func TestFetchedFilesAreTheirOwnersAlone(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows keeps people apart by access lists")
	}
	home := t.TempDir()
	for _, name := range []string{"HOME", "XDG_CACHE_HOME"} {
		t.Setenv(name, home)
	}
	if err := os.MkdirAll(fetchedFolder(), 0o755); err != nil {
		t.Fatal(err)
	}
	at, err := keepFetched("abc", "report.pdf", []byte("words"))
	if err != nil {
		t.Fatal(err)
	}
	for file, want := range map[string]os.FileMode{fetchedFolder(): 0o700, filepath.Dir(at): 0o700, at: 0o600} {
		st, err := os.Stat(file)
		if err != nil || st.Mode().Perm() != want {
			t.Errorf("%s is %v (%v), want %v", filepath.Base(file), st.Mode().Perm(), err, want)
		}
	}
}

// A phone's sign-out takes the files fetched from a machine and the pages made to play them, and nothing beside them.
func TestSignOutTakesTheFetchedFiles(t *testing.T) {
	home := t.TempDir()
	for _, name := range []string{"HOME", "XDG_CACHE_HOME", "LocalAppData"} {
		t.Setenv(name, home)
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		t.Fatal(err)
	}
	at, err := keepFetched("abc", "report.pdf", []byte("words"))
	if err != nil {
		t.Fatal(err)
	}
	players, err := playerDir()
	if err != nil {
		t.Fatal(err)
	}
	page, beside := filepath.Join(players, "one.html"), filepath.Join(cache, "somebody-else", "kept")
	for _, file := range []string{page, beside} {
		if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 2; i++ { // the second finds nothing, and that is no failure
		if err := ForgetFetched(); err != nil {
			t.Fatal(err)
		}
	}
	for _, file := range []string{at, page} {
		if _, err := os.Stat(file); !os.IsNotExist(err) {
			t.Errorf("%s outlived the sign-out (%v)", filepath.Base(file), err)
		}
	}
	if _, err := os.Stat(beside); err != nil {
		t.Errorf("a file that is not ours went too: %v", err)
	}
}
