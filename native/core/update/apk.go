package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// THE PHONE APP'S RELEASES. An Android phone has no daemon to ask GitHub for
// it, so the app asks itself: the latest release, its APK (mobile.yml attaches
// Cookrew-<version>-android.apk), and the sha256 GitHub publishes for it. The
// system then holds the APK to the installed app's signing key.

// LatestRelease is GitHub's answer for the newest published release.
const LatestRelease = "https://api.github.com/repos/cookrew/cookrew-app/releases/latest"

// APK is a release as a phone takes it. URL is "" while the release has no APK
// yet (the release is published before its APK is attached).
type APK struct {
	Version string
	URL     string
	SHA256  string
	Size    int64
}

var (
	plainVersion = regexp.MustCompile(`^\d+\.\d+\.\d+$`)
	sha256Digest = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
)

// LatestAPK asks api (LatestRelease) for the newest release and its APK.
func LatestAPK(ctx context.Context, client *http.Client, api string) (APK, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, api, nil)
	if err != nil {
		return APK{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Cookrew")
	res, err := client.Do(req)
	if err != nil {
		return APK{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return APK{}, fmt.Errorf("update: the release answered %d", res.StatusCode)
	}
	var said struct {
		Tag    string `json:"tag_name"`
		Assets []struct {
			Name   string `json:"name"`
			URL    string `json:"browser_download_url"`
			Digest string `json:"digest"`
			Size   int64  `json:"size"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&said); err != nil {
		return APK{}, fmt.Errorf("update: unreadable release: %w", err)
	}
	out := APK{Version: strings.TrimPrefix(said.Tag, "v")}
	if !plainVersion.MatchString(out.Version) {
		return APK{}, fmt.Errorf("update: %q is no version", said.Tag)
	}
	for _, a := range said.Assets {
		if a.Name != "Cookrew-"+out.Version+"-android.apk" || !sha256Digest.MatchString(a.Digest) ||
			!strings.HasPrefix(a.URL, Releases) || a.Size <= 0 || a.Size > MaxArchive {
			continue
		}
		out.URL, out.SHA256, out.Size = a.URL, strings.TrimPrefix(a.Digest, "sha256:"), a.Size
	}
	return out, nil
}

// Newer says whether release is a later version than running. A dev build
// (0.8.262-dev+abc) counts as the release it was made after.
func Newer(release, running string) bool {
	running, _, _ = strings.Cut(running, "-")
	if !plainVersion.MatchString(release) || !plainVersion.MatchString(running) {
		return false
	}
	a, b := strings.Split(release, "."), strings.Split(running, ".")
	for i := range a {
		x, _ := strconv.Atoi(a[i])
		y, _ := strconv.Atoi(b[i])
		if x != y {
			return x > y
		}
	}
	return false
}

// FetchAPK downloads apk into dir and answers its file, checked against its
// sha256. One already there is used as it is; a download cut short (a phone
// freezes an app it no longer shows) goes on where it stopped. Any other
// version's file in dir is removed. progress gets the bytes held so far.
func FetchAPK(ctx context.Context, client *http.Client, apk APK, dir string, progress func(int64)) (string, error) {
	if apk.URL == "" || apk.SHA256 == "" || !plainVersion.MatchString(apk.Version) {
		return "", errors.New("update: the release has no APK")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	name := "Cookrew-" + apk.Version + ".apk"
	done, part := filepath.Join(dir, name), filepath.Join(dir, name+".part")
	if old, err := os.ReadDir(dir); err == nil {
		for _, e := range old {
			if e.Name() != name && e.Name() != name+".part" {
				_ = os.Remove(filepath.Join(dir, e.Name()))
			}
		}
	}
	if held := HeldAPK(apk, dir); held != "" {
		return held, nil
	}
	_ = os.Remove(done)
	if err := fetchRest(ctx, client, apk, part, progress); err != nil {
		return "", err
	}
	sum, err := fileSHA256(part)
	if err != nil {
		return "", err
	}
	if sum != apk.SHA256 {
		_ = os.Remove(part)
		return "", errors.New("update: the download is not the release's APK")
	}
	return done, os.Rename(part, done)
}

// HeldAPK is apk's file in dir, downloaded before and still the release's; "" when there is none.
func HeldAPK(apk APK, dir string) string {
	if apk.SHA256 == "" || !plainVersion.MatchString(apk.Version) {
		return ""
	}
	path := filepath.Join(dir, "Cookrew-"+apk.Version+".apk")
	if sum, err := fileSHA256(path); err != nil || sum != apk.SHA256 {
		return ""
	}
	return path
}

// fetchRest brings part to apk's size, from the bytes it already has.
func fetchRest(ctx context.Context, client *http.Client, apk APK, part string, progress func(int64)) error {
	f, err := os.OpenFile(part, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	have, err := f.Seek(0, io.SeekEnd)
	if err != nil {
		return err
	}
	if have == apk.Size {
		return nil
	}
	if have > apk.Size {
		have = 0
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apk.URL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Cookrew")
	if have > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", have))
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusPartialContent:
	case http.StatusOK:
		have = 0 // the whole file, whatever was asked
	default:
		return fmt.Errorf("update: the download answered %d", res.StatusCode)
	}
	if err := f.Truncate(have); err != nil {
		return err
	}
	if _, err := f.Seek(have, io.SeekStart); err != nil {
		return err
	}
	w := &countingWriter{w: f, n: have, told: progress}
	if _, err := io.Copy(w, io.LimitReader(res.Body, apk.Size-have+1)); err != nil {
		return err
	}
	if w.n != apk.Size {
		return fmt.Errorf("update: %d bytes of %d", w.n, apk.Size)
	}
	return f.Close()
}

type countingWriter struct {
	w    io.Writer
	n    int64
	told func(int64)
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	if c.told != nil {
		c.told(c.n)
	}
	return n, err
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
