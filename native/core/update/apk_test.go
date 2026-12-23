package update

import (
	"bytes"
	"context"
	"crypto/sha512"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		release, running string
		want             bool
	}{
		{"0.8.263", "0.8.262", true}, {"0.8.262", "0.8.262", false}, {"0.8.99", "0.8.262", false},
		{"0.9.0", "0.8.262", true}, {"0.8.263", "0.8.262-dev+abc123def", true},
		{"0.8.262", "0.8.262-dev+abc123def", false}, {"0.8.263", "", false}, {"nightly", "0.8.1", false},
	} {
		if got := Newer(c.release, c.running); got != c.want {
			t.Errorf("Newer(%q, %q) = %v", c.release, c.running, got)
		}
	}
}

func TestLatestAPK(t *testing.T) {
	sum := base64.StdEncoding.EncodeToString(make([]byte, 64))
	feed := func(name, sum string) string {
		return "version: 1.2.3\nfiles:\n  - url: " + name + "\n    sha512: " + sum + "\n    size: 9\n"
	}
	body := ""
	mux := http.NewServeMux()
	mux.HandleFunc("/latest", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/releases/download/v1.2.3/latest-android.yml", http.StatusFound)
	})
	mux.HandleFunc("/releases/download/", func(w http.ResponseWriter, r *http.Request) {
		if body == "" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, body)
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	ask := func() (APK, error) { return LatestAPK(context.Background(), srv.Client(), srv.URL+"/latest") }
	// The release is out, its APK is not.
	if got, err := ask(); err != nil || got != (APK{Version: "1.2.3"}) {
		t.Fatalf("%+v %v", got, err)
	}
	body = feed("Cookrew-1.2.3-android.apk", sum)
	want := APK{Version: "1.2.3", URL: Releases + "v1.2.3/Cookrew-1.2.3-android.apk", SHA512: sum, Size: 9}
	if got, err := ask(); err != nil || got != want {
		t.Fatalf("%+v %v", got, err)
	}
	for _, b := range []string{feed("https://example.com/a.apk", sum), feed("Cookrew-1.2.3-android.apk", "short"), "<html>"} {
		body = b
		if got, err := ask(); err == nil {
			t.Fatalf("took %q: %+v", b, got)
		}
	}
}

func TestFetchAPKGoesOnWhereItStopped(t *testing.T) {
	data := bytes.Repeat([]byte("cookrew "), 4096)
	sum := sha512.Sum512(data)
	var ranges []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ranges = append(ranges, r.Header.Get("Range"))
		http.ServeContent(w, r, "a.apk", time.Time{}, bytes.NewReader(data))
	}))
	defer srv.Close()
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "Cookrew-1.2.2.apk"), []byte("old"), 0o600)
	os.WriteFile(filepath.Join(dir, "Cookrew-1.2.3.apk.part"), data[:1000], 0o600)
	apk := APK{Version: "1.2.3", URL: srv.URL, SHA512: base64.StdEncoding.EncodeToString(sum[:]), Size: int64(len(data))}
	var last int64
	path, err := FetchAPK(context.Background(), srv.Client(), apk, dir, func(n int64) { last = n })
	if err != nil || last != apk.Size {
		t.Fatalf("%v, %d of %d", err, last, apk.Size)
	}
	if got, _ := os.ReadFile(path); !bytes.Equal(got, data) {
		t.Fatal("the file is not the release's")
	}
	if left, _ := os.ReadDir(dir); len(left) != 1 {
		t.Fatalf("left behind: %v", left)
	}
	// Held already: no second download.
	if again, err := FetchAPK(context.Background(), srv.Client(), apk, dir, nil); err != nil || again != path {
		t.Fatalf("%q %v", again, err)
	}
	if len(ranges) != 1 || ranges[0] != "bytes=1000-" {
		t.Fatalf("asked %q", ranges)
	}
}

func TestFetchAPKRefusesOtherBytes(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("evil")) }))
	defer srv.Close()
	dir := t.TempDir()
	apk := APK{Version: "1.2.3", URL: srv.URL, SHA512: base64.StdEncoding.EncodeToString(make([]byte, 64)), Size: 4}
	if _, err := FetchAPK(context.Background(), srv.Client(), apk, dir, nil); err == nil {
		t.Fatal("took bytes that are not the release's")
	}
	if left, _ := os.ReadDir(dir); len(left) != 0 {
		t.Fatalf("kept %v", left)
	}
}
