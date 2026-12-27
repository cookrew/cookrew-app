package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// streamedFiles is a phone's source whose machine streams file artifacts: each
// ask answers at most cut bytes (0: all of them) and then the line drops.
type streamedFiles struct {
	*phoneFiles
	byID   map[string][]byte
	cut    int
	piece  int  // a room's machine: answers at most this much, and says when there is more
	whole  bool // a way that carries no range: each ask is answered from the first byte
	refuse error
	asks   []int64
}

type cutBody struct {
	r    io.Reader
	drop bool
}

func (b *cutBody) Read(p []byte) (int, error) {
	n, err := b.r.Read(p)
	if err == io.EOF && b.drop {
		return n, errors.New("the line dropped")
	}
	return n, err
}
func (b *cutBody) Close() error { return nil }

func (s *streamedFiles) PullFile(_ context.Context, id, _ string, from int64) (source.FilePart, error) {
	s.asks = append(s.asks, from)
	if s.refuse != nil {
		return source.FilePart{}, s.refuse
	}
	if s.whole {
		from = 0
	}
	rest, more := s.byID[id][from:], false
	if s.piece > 0 && len(rest) > s.piece {
		rest, more = rest[:s.piece], true
	}
	drop := s.cut > 0 && len(rest) > s.cut
	if drop {
		rest = rest[:s.cut]
	}
	return source.FilePart{Body: &cutBody{r: bytes.NewReader(rest), drop: drop}, Resumed: from > 0, More: more}, nil
}

// noDoor is such a source on a way with no line to the machine's FTP door, as a room's member has none.
type noDoor struct{ *streamedFiles }

func (noDoor) FetchFile(context.Context, string, string, io.Writer) error { return source.ErrNoFTP }

func noPullPause(t *testing.T) {
	t.Helper()
	was := pullPause
	pullPause = func(int) time.Duration { return 0 }
	t.Cleanup(func() { pullPause = was })
}

func patterned(n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte(i*7 + i>>8)
	}
	return b
}

// A fetch whose line drops is taken up from the byte it stopped at, lands whole
// in the cache, and says how far it is on the way.
func TestAFileIsPulledToTheCacheAndPickedUpWhereTheLineDropped(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	noPullPause(t)
	data := patterned(1000)
	src := &streamedFiles{byID: map[string][]byte{"f1": data}, cut: 300}
	var seen []int64
	p := filePull{src: src, id: "f1", ws: "w", name: "model.gguf", hash: hashOf(data), size: int64(len(data)),
		progress: func(done int64) { seen = append(seen, done) }}
	got, err := p.run(context.Background())
	if err != nil || got.path == "" || !fileHolds(got.path, data) {
		t.Fatalf("run = %+v, %v", got, err)
	}
	if want := []int64{0, 300, 600, 900}; len(src.asks) != len(want) || src.asks[1] != 300 || src.asks[3] != 900 {
		t.Fatalf("asked from %v, want %v", src.asks, want)
	}
	if len(seen) == 0 || seen[len(seen)-1] != 1000 {
		t.Fatalf("progress %v", seen)
	}
	if _, err := os.Stat(got.path + ".part"); !os.IsNotExist(err) {
		t.Fatal("the part file was left")
	}
	// Kept: asked again, the machine is not.
	src.asks = nil
	if again, err := p.run(context.Background()); err != nil || again.path != got.path || len(src.asks) != 0 {
		t.Fatalf("again = %+v, %v, asks %v", again, err, src.asks)
	}
}

// A file that comes in pieces is asked for piece by piece, its size known or not, and a cut costs
// the rest of one piece.
func TestAFileInPiecesIsAskedForUntilItIsWhole(t *testing.T) {
	noPullPause(t)
	data := patterned(1000)
	for _, one := range []struct {
		size int64
		cut  int
		asks string
	}{{1000, 0, "[0 400 800]"}, {0, 0, "[0 400 800]"}, {1000, 300, "[0 300 600 900]"}} {
		t.Setenv("HOME", t.TempDir())
		src := &streamedFiles{byID: map[string][]byte{"f1": data}, piece: 400, cut: one.cut}
		got, err := filePull{src: src, id: "f1", name: "a.bin", hash: hashOf(data), size: one.size}.run(context.Background())
		if err != nil || !fileHolds(got.path, data) || fmt.Sprint(src.asks) != one.asks {
			t.Fatalf("%+v: %+v, %v, asks %v", one, got, err, src.asks)
		}
	}
}

// Where no range is carried, a fetch that is cut starts over; not for ever, and the person is told.
func TestAFetchThatOnlyStartsOverEndsWithWhy(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	noPullPause(t)
	data := patterned(1000)
	src := &streamedFiles{phoneFiles: &phoneFiles{}, byID: map[string][]byte{"f1": data}, cut: 700, whole: true}
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	p := filePull{src: noDoor{src}, id: "f1", name: "a.bin", hash: hashOf(data), size: 1000}
	if _, err := p.run(ctx); !errors.Is(err, errKeepsCutting) || len(src.asks) != 4 {
		t.Fatalf("run = %v, asks %v", err, src.asks)
	}
	// What it held is still held: on a way that carries ranges now, the next Get it goes on from there.
	src.whole, src.cut, src.asks = false, 0, nil
	if got, err := p.run(ctx); err != nil || !fileHolds(got.path, data) || fmt.Sprint(src.asks) != "[700]" {
		t.Fatalf("again = %+v, %v, asks %v", got, err, src.asks)
	}
}

// What an earlier run left in the part file is carried on from.
func TestAPartFileOfAnEarlierRunIsCarriedOnFrom(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	data := patterned(500)
	at, _ := fetchedPath(hashOf(data), "a.bin")
	if _, err := keepFetched(hashOf(data), "a.bin.part", data[:200]); err != nil {
		t.Fatal(err)
	}
	src := &streamedFiles{byID: map[string][]byte{"f1": data}}
	got, err := filePull{src: src, id: "f1", name: "a.bin", hash: hashOf(data), size: 500}.run(context.Background())
	if err != nil || got.path != at || !fileHolds(at, data) || len(src.asks) != 1 || src.asks[0] != 200 {
		t.Fatalf("run = %+v, %v, asks %v", got, err, src.asks)
	}
}

// A machine that streams no file is asked at its FTP door; bytes that are not the card's are refused.
func TestAMachineThatStreamsNoFileIsAskedAtItsDoor(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	data := patterned(64)
	door := &phoneFiles{files: map[string][]byte{"/w/a.bin": data}}
	src := &streamedFiles{phoneFiles: door, refuse: source.ErrNotStreamed}
	got, err := filePull{src: src, id: "f1", ws: "w", name: "a.bin", hash: hashOf(data), size: 64}.run(context.Background())
	if err != nil || !fileHolds(got.path, data) || len(src.asks) != 1 || len(door.fetched) != 1 {
		t.Fatalf("run = %+v, %v, asks %v door %v", got, err, src.asks, door.fetched)
	}
	other := patterned(64)
	other[3] ^= 1
	_, err = filePull{src: &streamedFiles{byID: map[string][]byte{"f2": other}}, id: "f2", name: "b.bin", hash: hashOf(data), size: 64}.run(context.Background())
	if !errors.Is(err, errWrongBytes) {
		t.Fatalf("other bytes = %v", err)
	}
	if at, _ := fetchedPath(hashOf(data), "b.bin"); fileHolds(at, other) {
		t.Fatal("bytes of another file were kept")
	}
	if _, err := (filePull{src: struct{}{}, id: "f3", name: "c.bin", hash: "00", size: 1}).run(context.Background()); !errors.Is(err, errNoFetch) {
		t.Fatalf("no way = %v", err)
	}
}

// onAndOn is a machine that goes on sending, whatever the file's size; taken counts what was read of it.
type onAndOn struct {
	*phoneFiles
	taken  int64
	refuse error
}

type onAndOnBody struct{ s *onAndOn }

func (b onAndOnBody) Read(p []byte) (int, error) {
	if b.s.taken > 64<<20 {
		return 0, io.EOF
	}
	b.s.taken += int64(len(p))
	return len(p), nil
}
func (b onAndOnBody) Close() error { return nil }

func (s *onAndOn) PullFile(context.Context, string, string, int64) (source.FilePart, error) {
	return source.FilePart{Body: onAndOnBody{s}}, s.refuse
}

func (s *onAndOn) FetchFile(_ context.Context, _, _ string, w io.Writer) error {
	if _, err := io.Copy(w, onAndOnBody{s}); err != nil {
		return fmt.Errorf("FTP RETR: %w", err)
	}
	return nil
}

// A machine that sends more than the card's file holds is stopped there, by either way in, and
// what it sent is not kept to go on from.
func TestAFetchStopsAtTheFilesSize(t *testing.T) {
	for name, refuse := range map[string]error{"the route": nil, "the door": source.ErrNotStreamed} {
		t.Setenv("HOME", t.TempDir())
		noPullPause(t)
		src := &onAndOn{phoneFiles: &phoneFiles{}, refuse: refuse}
		_, err := filePull{src: src, id: "f1", ws: "w", name: "a.bin", hash: "00", size: 300_000}.run(context.Background())
		// In the words of a file of other bytes: past the card's size it is one (file_view_test.go holds
		// what the card then says).
		if err != errWrongBytes {
			t.Errorf("%s: %v", name, err)
		}
		if src.taken > 400_000 {
			t.Errorf("%s: %d bytes taken of a file of 300000", name, src.taken)
		}
		at, _ := fetchedPath("00", "a.bin")
		if _, err := os.Stat(at + ".part"); !os.IsNotExist(err) {
			t.Errorf("%s: a part file was left", name)
		}
	}
}

// A build with no disk holds the bytes, up to its cap.
func TestABuildWithNoDiskHoldsTheBytes(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	noPullPause(t)
	pullInMemory = true
	t.Cleanup(func() { pullInMemory = false })
	data := patterned(700)
	src := &streamedFiles{byID: map[string][]byte{"f1": data}, cut: 256}
	got, err := filePull{src: src, id: "f1", name: "a.bin", hash: hashOf(data), size: 700}.run(context.Background())
	if err != nil || got.path != "" || !bytes.Equal(got.data, data) {
		t.Fatalf("run = path %q %d bytes, %v", got.path, len(got.data), err)
	}
	if at, _ := fetchedPath(hashOf(data), "a.bin"); fileHolds(at, data) {
		t.Fatal("a build with no disk wrote to it")
	}
	if _, err := (filePull{src: src, id: "f1", name: "a.bin", hash: "00", size: pullHeldMax + 1}).run(context.Background()); !errors.Is(err, errTooBigToHold) {
		t.Fatalf("past the cap = %v", err)
	}
}

// The face of a file of another machine: Get it fetches it over the stream and
// hands it to the system; from then on it is here.
func TestGetItFetchesTheFileAndHandsItToTheSystem(t *testing.T) {
	apk := patterned(4096)
	s, _, door, updates := phoneFileStore(t, "app-release.apk", apk, apk)
	src := &streamedFiles{phoneFiles: door, byID: map[string][]byte{"f1": apk}}
	s.src = src
	handed := make(chan string, 1)
	was := handFile
	handFile = func(here pulled, name string) { handed <- here.path + "|" + name }
	t.Cleanup(func() { handFile = was })
	var card *Card
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].ID == "f1" {
			card = &s.Workspace.Nodes[i]
		}
	}
	if got := s.fetchedFile(card); got.phase != "" {
		t.Fatalf("nothing is here yet: %+v", got.phase)
	}
	s.getFile(card)
	if got := s.fileFetches[card.File.Hash]; got.phase != "loading" || !got.hand {
		t.Fatalf("after Get it: %q hand %v", got.phase, got.hand)
	}
	(<-updates)()
	got := s.fileFetches[card.File.Hash]
	at, _ := fetchedPath(hashOf(apk), "app-release.apk")
	if got.phase != "ready" || got.path != at || !fileHolds(at, apk) || got.progressWords() != "4.0 KB of 4.0 KB" {
		t.Fatalf("fetched: %q %q %q", got.phase, got.path, got.progressWords())
	}
	select {
	case h := <-handed:
		if h != at+"|app-release.apk" {
			t.Fatalf("handed %q", h)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the fetched file was not handed to the system")
	}
	if len(door.fetched) != 0 {
		t.Fatalf("the door was asked: %v", door.fetched)
	}
}

func TestTheFaceSaysWhatAFileIs(t *testing.T) {
	for name, want := range map[string]string{"app-release.apk": "App · APK", "q3.PDF": "Document · PDF", "a.tar.gz": "Archive · GZ",
		"clip.mov": "Video · MOV", "README": "File", "m.gguf": "File · GGUF", "shot.png": "Image · PNG"} {
		if got := fileKindWords(name); got != want {
			t.Errorf("fileKindWords(%q) = %q, want %q", name, got, want)
		}
	}
	for name, want := range map[string]bool{"setup.exe": true, "run.SH": true, "a.pdf": false, "x.apk": false, "tool.command": true} {
		if runsWhenOpened(name) != want {
			t.Errorf("runsWhenOpened(%q) != %v", name, want)
		}
	}
}

// An empty page is fetched once: a card that shows nothing has still been given its page.
func TestAnEmptyPageIsFetchedOnce(t *testing.T) {
	s, _, src, updates := phoneFileStore(t, "blank.html", nil, nil)
	drawFile(s)
	(<-updates)()
	drawFile(s)
	drawFile(s)
	select {
	case <-updates:
		t.Fatal("the empty page was fetched again")
	case <-time.After(50 * time.Millisecond):
	}
	if len(src.fetched) != 1 {
		t.Fatalf("fetched %v, want once", src.fetched)
	}
}
