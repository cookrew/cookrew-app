package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"hash"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// A FILE COMES TO THIS DEVICE AS IT IS READ. Its bytes are asked of the machine's
// artifact route, whole or a piece at a time (source.FilePulling · artifact-serve.ts), and
// written to the cache as they arrive, hashed on the way: nothing is held whole,
// the card says how far it is, and a line that drops is picked up from the byte
// it stopped at (Range, If-Range the card's hash). A machine that streams no
// file (an older build) is asked at its FTP door instead (source.FileFetching).

// pullTries is how many times in a row a fetch that moved no byte is asked again.
const pullTries = 4

// pullStarts is how many times a fetch that holds bytes may go back to the file's first one,
// where the way to the machine carries no range: past it the person is told, not kept waiting
// for a line that is cut each time.
const pullStarts = 2

// pullHeldMax is the most a build with no disk (the browser console) holds of one file.
const pullHeldMax = 64 << 20

// pullInMemory: this build has no disk to keep a file on; its bytes are held.
var pullInMemory = runtime.GOOS == "js"

// pullPause is the wait before the nth ask again.
var pullPause = func(n int) time.Duration { return time.Duration(n+1) * 400 * time.Millisecond }

// pullTime is the longest a fetch of size bytes may take: ten minutes, and a minute more per 8 MB.
func pullTime(size int64) time.Duration {
	return 10*time.Minute + time.Duration(size>>23)*time.Minute
}

var (
	// errNoFetch is a source with no way to a machine's files.
	errNoFetch = errors.New("this device cannot fetch files from that machine")
	// errTooBigToHold is a file past what a build with no disk holds.
	errTooBigToHold = errors.New("it is too large to fetch in a browser")
	// errPastItsSize is the sink's refusal of a machine that sends more than the file's size as its card
	// says it. There is no slack: the card's size and its sha256 are of the same bytes, so one more is
	// another file, and the fetch answers what another file's bytes are answered with (errWrongBytes).
	errPastItsSize = errors.New("the machine sent more than that file holds")
	// errKeepsCutting is a file that has to come in one go, on a line that is cut before its end.
	errKeepsCutting = errors.New("the connection was cut each time before the whole file was here")
)

// filePull is one fetch of a file artifact's bytes to this device.
type filePull struct {
	src      any // the store's source: FilePulling, FileFetching, or neither
	id       string
	ws       string
	name     string
	hash     string
	size     int64
	progress func(done int64)
}

// pulled is a fetched file: where it is kept, or its bytes where there is no disk.
type pulled struct {
	path string
	data []byte
}

// bytes is the file's bytes, read from where they are kept.
func (p pulled) bytes() ([]byte, error) {
	if p.path == "" {
		return p.data, nil
	}
	return os.ReadFile(p.path)
}

// pullSink is where a fetch's bytes land: the cache's part file (f), or memory.
type pullSink struct {
	f    *os.File
	mem  bytes.Buffer
	sum  hash.Hash
	held int64
	size int64 // the card's; 0 when it says none
	say  func(int64)
}

func (k *pullSink) Write(p []byte) (int, error) {
	var n int
	var err error
	if k.size > 0 && k.held+int64(len(p)) > k.size {
		return 0, errPastItsSize
	}
	if k.f != nil {
		n, err = k.f.Write(p)
	} else if k.held+int64(len(p)) > pullHeldMax {
		return 0, errTooBigToHold
	} else {
		n, err = k.mem.Write(p)
	}
	k.sum.Write(p[:n])
	k.held += int64(n)
	if k.say != nil {
		k.say(k.held)
	}
	return n, err
}

// restart forgets every byte held: the next one is the file's first.
func (k *pullSink) restart() error {
	k.sum.Reset()
	k.held = 0
	k.mem.Reset()
	if k.say != nil {
		k.say(0)
	}
	if k.f == nil {
		return nil
	}
	if err := k.f.Truncate(0); err != nil {
		return err
	}
	_, err := k.f.Seek(0, io.SeekStart)
	return err
}

// doorSink takes a file from its first byte: what the sink held goes when that byte comes.
type doorSink struct {
	sink  *pullSink
	begun bool
}

func (d *doorSink) begin() error {
	if d.begun {
		return nil
	}
	d.begun = true
	return d.sink.restart()
}

func (d *doorSink) Write(p []byte) (int, error) {
	if err := d.begin(); err != nil {
		return 0, err
	}
	return d.sink.Write(p)
}

// carryOn takes up what an earlier try left in the part file, when it is short of the whole.
func (k *pullSink) carryOn(hash string, size int64) error {
	if k.f == nil {
		return nil
	}
	n, err := io.Copy(k.sum, k.f)
	if err != nil || hash == "" || n == 0 || (size > 0 && n >= size) {
		return k.restart()
	}
	k.held = n
	if k.say != nil {
		k.say(n)
	}
	return nil
}

// run fetches the bytes and answers where they are. A file already kept (its
// bytes still the card's) is answered as it is.
func (p filePull) run(ctx context.Context) (pulled, error) {
	puller, canPull := p.src.(source.FilePulling)
	fetcher, canFetch := p.src.(source.FileFetching)
	sink := &pullSink{sum: sha256.New(), size: p.size, say: p.progress}
	at, part := "", ""
	if !pullInMemory {
		at, _ = fetchedPath(p.hash, p.name)
		if keptIs(at, p.hash, p.size) {
			return pulled{path: at}, nil
		}
		if !canPull && !canFetch {
			return pulled{}, errNoFetch
		}
		if err := makeFetchedFolder(at); err != nil {
			return pulled{}, err
		}
		part = at + ".part"
		f, err := os.OpenFile(part, os.O_RDWR|os.O_CREATE, 0o600)
		if err != nil {
			return pulled{}, err
		}
		defer f.Close()
		sink.f = f
		if err := sink.carryOn(p.hash, p.size); err != nil {
			return pulled{}, err
		}
	} else if !canPull && !canFetch {
		return pulled{}, errNoFetch
	} else if p.size > pullHeldMax {
		return pulled{}, errTooBigToHold
	}

	got, last := false, error(nil)
	if canPull {
		got, last = p.pull(ctx, puller, sink)
		if ctx.Err() != nil {
			return pulled{}, ctx.Err()
		}
	}
	// Not past the card's size (that is another file): the door is asked.
	if !got && canFetch && !errors.Is(last, errTooBigToHold) && !errors.Is(last, errPastItsSize) {
		// What is held stays until the door gives a byte: it is what the next Get it goes on from.
		door := &doorSink{sink: sink}
		err := fetcher.FetchFile(ctx, p.ws, p.name, door)
		if err == nil {
			err = door.begin() // an empty file
		}
		got = err == nil
		// No door at all says nothing about the file: what the route said stands.
		if err != nil && (last == nil || !errors.Is(err, source.ErrNoFTP)) {
			last = err
		}
	}
	if !got {
		if last == nil {
			last = errNoFetch
		}
		if errors.Is(last, errPastItsSize) {
			// What is held is another file's: the next Get it does not go on from it, and the person is
			// told what bytes that are not the card's are told.
			if sink.f != nil {
				sink.f.Close()
				os.Remove(part)
			}
			return pulled{}, errWrongBytes
		}
		return pulled{}, last
	}
	if p.hash != "" && hex.EncodeToString(sink.sum.Sum(nil)) != p.hash {
		if sink.f != nil {
			sink.f.Close()
			os.Remove(part)
		}
		return pulled{}, errWrongBytes
	}
	if sink.f == nil {
		return pulled{data: sink.mem.Bytes()}, nil
	}
	if err := sink.f.Close(); err != nil {
		return pulled{}, err
	}
	if err := os.Rename(part, at); err != nil {
		return pulled{}, err
	}
	return pulled{path: at}, nil
}

// pull asks the artifact route until the file is whole, each ask from the byte
// the last one stopped at; it gives up after pullTries asks that moved nothing,
// once it would start over more than pullStarts times, and at once when the
// machine answers that it streams no such file.
func (p filePull) pull(ctx context.Context, puller source.FilePulling, sink *pullSink) (bool, error) {
	var last error
	starts := 0
	for idle := 0; idle < pullTries; idle++ {
		if idle > 0 {
			select {
			case <-ctx.Done():
				return false, ctx.Err()
			case <-time.After(pullPause(idle)):
			}
		}
		part, err := puller.PullFile(ctx, p.id, p.hash, sink.held)
		if err != nil {
			last = err
			var refused *api.HTTPError
			if errors.As(err, &refused) || errors.Is(err, source.ErrNotStreamed) {
				return false, last
			}
			continue
		}
		if !part.Resumed && sink.held > 0 {
			if starts++; starts > pullStarts {
				part.Body.Close()
				return false, errKeepsCutting
			}
			if err := sink.restart(); err != nil {
				part.Body.Close()
				return false, err
			}
		}
		before := sink.held
		_, err = io.Copy(sink, part.Body)
		part.Body.Close()
		switch {
		case err == nil && !part.More && (p.size <= 0 || sink.held == p.size):
			return true, nil
		case errors.Is(err, errTooBigToHold), errors.Is(err, errPastItsSize):
			return false, err
		case ctx.Err() != nil:
			return false, ctx.Err()
		case err == nil:
			err = io.ErrUnexpectedEOF
		}
		last = err
		if sink.held > before {
			idle = -1 // it moved: the next piece, or the rest of a cut one, is asked for at once
		}
	}
	return false, last
}

// keptIs is whether the file at path is size bytes whose sha256 is hash.
func keptIs(path, hash string, size int64) bool {
	st, err := os.Stat(path)
	if err != nil || !st.Mode().IsRegular() || hash == "" || (size > 0 && st.Size() != size) {
		return false
	}
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	sum := sha256.New()
	if _, err := io.Copy(sum, f); err != nil {
		return false
	}
	return hex.EncodeToString(sum.Sum(nil)) == hash
}

// runsWhenOpened is a file the system would run, not show: one fetched from
// another machine is shown in its folder, never opened by a press here.
func runsWhenOpened(name string) bool {
	switch strings.ToLower(strings.TrimPrefix(filepath.Ext(name), ".")) {
	case "app", "exe", "msi", "bat", "cmd", "com", "scr", "ps1", "vbs", "sh", "bash", "zsh", "command", "tool",
		"pkg", "jar", "workflow", "scpt", "desktop", "appimage", "run", "bin":
		return true
	}
	return false
}
