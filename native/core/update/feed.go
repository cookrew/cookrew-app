// Package update installs a newer Cookrew over the running bundle, as the
// Electron app's electron-updater (Squirrel.Mac) did: from the same release
// assets electron-builder publishes, by the same rules (update-install.ts).
//
//   - The feed is the release's latest-mac.yml; the archive is the zip it
//     names for this Mac's architecture, checked against its sha512.
//   - Only a build signed with a real identity installs (an ad hoc build
//     stays on the release page), and only a download that satisfies the
//     running bundle's designated requirement, with its identifier, is
//     installed: the requirement names the team alone (designated.mac.rqs).
//   - The new bundle is swapped in atomically (renamex_np RENAME_SWAP) next
//     to the old one, and the app starts again once this process has exited.
//
// Whether to look, and what was found, is the daemon's (update-check.ts):
// it asks GitHub and publishes update:status. This package is the installer
// the Electron shell got from electron-updater.
package update

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"runtime"
	"strconv"
	"strings"
)

// Releases is where a version's assets are downloaded from.
const Releases = "https://github.com/cookrew/cookrew-app/releases/download/"

// FeedName is electron-builder's macOS feed (electron-builder.yml · publish).
const FeedName = "latest-mac.yml"

// MaxArchive bounds a download: a release zip is ~200 MB.
const MaxArchive = 2 << 30

// File is one asset the feed names.
type File struct {
	URL    string
	SHA512 string
	Size   int64
}

// Feed is latest-mac.yml as electron-updater reads it.
type Feed struct {
	Version string
	Files   []File
	// Path and SHA512 are the feed's top-level pair, the first archive, which
	// older feeds carry alone.
	Path, SHA512 string
}

// ParseFeed reads the YAML electron-builder writes: flat keys, and a files
// list of maps. It is not a general YAML reader, and refuses what it cannot read.
func ParseFeed(r io.Reader) (Feed, error) {
	var f Feed
	sc := bufio.NewScanner(io.LimitReader(r, 1<<20))
	var cur *File
	inFiles := false
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), " \t\r")
		if strings.TrimSpace(line) == "" || strings.HasPrefix(strings.TrimSpace(line), "#") {
			continue
		}
		indented := line[0] == ' ' || line[0] == '\t'
		if !indented {
			inFiles, cur = false, nil
		}
		text := strings.TrimSpace(line)
		if inFiles {
			if strings.HasPrefix(text, "- ") {
				f.Files = append(f.Files, File{})
				cur = &f.Files[len(f.Files)-1]
				text = strings.TrimSpace(text[2:])
			}
			if cur == nil {
				return Feed{}, fmt.Errorf("update: feed line %q outside a file", line)
			}
			k, v, ok := keyValue(text)
			if !ok {
				return Feed{}, fmt.Errorf("update: unreadable feed line %q", line)
			}
			switch k {
			case "url":
				cur.URL = v
			case "sha512":
				cur.SHA512 = v
			case "size":
				n, err := strconv.ParseInt(v, 10, 64)
				if err != nil {
					return Feed{}, fmt.Errorf("update: size %q: %w", v, err)
				}
				cur.Size = n
			}
			continue
		}
		k, v, ok := keyValue(text)
		if !ok {
			return Feed{}, fmt.Errorf("update: unreadable feed line %q", line)
		}
		switch k {
		case "version":
			f.Version = v
		case "path":
			f.Path = v
		case "sha512":
			f.SHA512 = v
		case "files":
			inFiles = true
		}
	}
	if err := sc.Err(); err != nil {
		return Feed{}, err
	}
	if f.Version == "" {
		return Feed{}, errors.New("update: the feed names no version")
	}
	return f, nil
}

func keyValue(s string) (k, v string, ok bool) {
	k, v, ok = strings.Cut(s, ":")
	if !ok {
		return "", "", false
	}
	v = strings.TrimSpace(v)
	if len(v) >= 2 && (v[0] == '\'' && v[len(v)-1] == '\'' || v[0] == '"' && v[len(v)-1] == '"') {
		v = v[1 : len(v)-1]
	}
	return strings.TrimSpace(k), v, true
}

// Archive is the zip of the feed for arch (runtime.GOARCH when ""): one
// named for it, else a universal one, else, on Intel, one named for no
// architecture (electron-builder leaves x64 unmarked).
func (f Feed) Archive(arch string) (File, error) {
	if arch == "" {
		arch = runtime.GOARCH
	}
	files := f.Files
	if len(files) == 0 && f.Path != "" {
		files = []File{{URL: f.Path, SHA512: f.SHA512}}
	}
	var mine, universal, plain *File
	for i := range files {
		u := strings.ToLower(files[i].URL)
		if !strings.HasSuffix(u, ".zip") || files[i].SHA512 == "" || strings.ContainsAny(files[i].URL, "/\\?#") || strings.HasPrefix(files[i].URL, ".") {
			continue
		}
		switch {
		case strings.Contains(u, "universal"):
			universal = &files[i]
		case strings.Contains(u, "arm64"):
			if arch == "arm64" {
				mine = &files[i]
			}
		case strings.Contains(u, "x64") || strings.Contains(u, "x86_64"):
			if arch == "amd64" {
				mine = &files[i]
			}
		default:
			plain = &files[i]
		}
	}
	switch {
	case mine != nil:
		return *mine, nil
	case universal != nil:
		return *universal, nil
	case plain != nil && arch == "amd64":
		return *plain, nil
	}
	return File{}, fmt.Errorf("update: %s names no zip for %s", FeedName, arch)
}
