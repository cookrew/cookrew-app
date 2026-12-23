package update

import (
	"context"
	"crypto/sha512"
	"encoding/base64"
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
// it, so the app asks itself, for the feed mobile.yml attaches beside the APK:
// latest-android.yml, in the shape of the desktops' feeds. It is a download,
// not GitHub's API, which answers a network's 61st question in an hour with
// 403 (a VPN's exit is one network). The system then holds the APK to the
// installed app's signing key.

// LatestAndroid is the newest release's feed for Android; GitHub sends it on to that release's own.
const LatestAndroid = "https://github.com/cookrew/cookrew-app/releases/latest/download/latest-android.yml"

// APK is a release as a phone takes it. URL is "" while the release has no APK
// yet (the release is published before its APK is attached).
type APK struct {
	Version string
	URL     string
	SHA512  string
	Size    int64
}

var (
	plainVersion = regexp.MustCompile(`^\d+\.\d+\.\d+$`)
	releaseInURL = regexp.MustCompile(`/releases/download/v(\d+\.\d+\.\d+)/`)
)

// LatestAPK asks feed (LatestAndroid) for the newest release and its APK.
func LatestAPK(ctx context.Context, client *http.Client, feed string) (APK, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, feed, nil)
	if err != nil {
		return APK{}, err
	}
	req.Header.Set("User-Agent", "Cookrew")
	res, err := client.Do(req)
	if err != nil {
		return APK{}, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		// The release is out and its APK is not: where GitHub sent the question says which.
		if m := releaseInURL.FindStringSubmatch(res.Request.URL.Path); m != nil {
			return APK{Version: m[1]}, nil
		}
	}
	if res.StatusCode != http.StatusOK {
		return APK{}, fmt.Errorf("update: the feed answered %d", res.StatusCode)
	}
	f, err := ParseFeed(res.Body)
	if err != nil {
		return APK{}, err
	}
	name := "Cookrew-" + f.Version + "-android.apk"
	if !plainVersion.MatchString(f.Version) {
		return APK{}, fmt.Errorf("update: %q is no version", f.Version)
	}
	for _, a := range f.Files {
		if sum, err := base64.StdEncoding.DecodeString(a.SHA512); a.URL == name && err == nil && len(sum) == sha512.Size && a.Size > 0 && a.Size <= MaxArchive {
			return APK{Version: f.Version, URL: Releases + "v" + f.Version + "/" + name, SHA512: a.SHA512, Size: a.Size}, nil
		}
	}
	return APK{}, errors.New("update: the feed names no APK")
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
// sha512. One already there is used as it is; a download cut short (a phone
// freezes an app it no longer shows) goes on where it stopped. Any other
// version's file in dir is removed. progress gets the bytes held so far.
func FetchAPK(ctx context.Context, client *http.Client, apk APK, dir string, progress func(int64)) (string, error) {
	if apk.URL == "" || apk.SHA512 == "" || !plainVersion.MatchString(apk.Version) {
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
	sum, err := apkSHA512(part)
	if err != nil {
		return "", err
	}
	if sum != apk.SHA512 {
		_ = os.Remove(part)
		return "", errors.New("update: the download is not the release's APK")
	}
	return done, os.Rename(part, done)
}

// HeldAPK is apk's file in dir, downloaded before and still the release's; "" when there is none.
func HeldAPK(apk APK, dir string) string {
	if apk.SHA512 == "" || !plainVersion.MatchString(apk.Version) {
		return ""
	}
	path := filepath.Join(dir, "Cookrew-"+apk.Version+".apk")
	if sum, err := apkSHA512(path); err != nil || sum != apk.SHA512 {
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

func apkSHA512(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha512.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(h.Sum(nil)), nil
}
