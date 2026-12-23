package update

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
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
	digest := "sha256:" + hex.EncodeToString(make([]byte, 32))
	body := ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) }))
	defer srv.Close()
	asset := func(url, digest string) string {
		return fmt.Sprintf(`{"tag_name":"v1.2.3","assets":[{"name":"Cookrew-1.2.3-android.apk","size":9,"digest":%q,"browser_download_url":%q}]}`, digest, url)
	}
	body = asset(Releases+"v1.2.3/a.apk", digest)
	got, err := LatestAPK(context.Background(), srv.Client(), srv.URL)
	if err != nil || got.Version != "1.2.3" || got.URL == "" || got.Size != 9 || len(got.SHA256) != 64 {
		t.Fatalf("%+v %v", got, err)
	}
	// No APK yet, one with no digest, one from elsewhere: a version with nothing to download.
	for _, b := range []string{`{"tag_name":"v1.2.3","assets":[]}`, asset(Releases+"v1.2.3/a.apk", ""), asset("https://example.com/a.apk", digest)} {
		body = b
		if got, err := LatestAPK(context.Background(), srv.Client(), srv.URL); err != nil || got.Version != "1.2.3" || got.URL != "" {
			t.Fatalf("%s: %+v %v", b, got, err)
		}
	}
}

func TestFetchAPKGoesOnWhereItStopped(t *testing.T) {
	data := bytes.Repeat([]byte("cookrew "), 4096)
	sum := sha256.Sum256(data)
	var ranges []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ranges = append(ranges, r.Header.Get("Range"))
		http.ServeContent(w, r, "a.apk", time.Time{}, bytes.NewReader(data))
	}))
	defer srv.Close()
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "Cookrew-1.2.2.apk"), []byte("old"), 0o600)
	os.WriteFile(filepath.Join(dir, "Cookrew-1.2.3.apk.part"), data[:1000], 0o600)
	apk := APK{Version: "1.2.3", URL: srv.URL, SHA256: hex.EncodeToString(sum[:]), Size: int64(len(data))}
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
	apk := APK{Version: "1.2.3", URL: srv.URL, SHA256: hex.EncodeToString(make([]byte, 32)), Size: 4}
	if _, err := FetchAPK(context.Background(), srv.Client(), apk, dir, nil); err == nil {
		t.Fatal("took bytes that are not the release's")
	}
	if left, _ := os.ReadDir(dir); len(left) != 0 {
		t.Fatalf("kept %v", left)
	}
}
