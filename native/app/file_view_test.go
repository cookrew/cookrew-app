package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"mime"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/egoist/mygo/ui"
)

// phoneFiles is a phone's source: a machine reached over the relay (artifact
// routes, so the bytes are not on this disk) whose FTP door answers FetchFile.
type phoneFiles struct {
	*cookieSource
	files   map[string][]byte // "/<workspace>/<name>" → bytes
	fetched []string
}

func (p *phoneFiles) ArtifactView(context.Context, string) (*api.Answer, error) {
	return nil, errors.New("not here")
}
func (p *phoneFiles) FilesRoots(context.Context) (*api.Answer, error) {
	return nil, errors.New("not here")
}
func (p *phoneFiles) FilesList(context.Context, string, string) (*api.Answer, error) {
	return nil, errors.New("not here")
}
func (p *phoneFiles) FilesRaw(context.Context, string, string) (*api.Answer, error) {
	return nil, errors.New("not here")
}
func (p *phoneFiles) FetchFile(_ context.Context, ws, name string, w io.Writer) error {
	at := "/" + ws + "/" + name
	p.fetched = append(p.fetched, at)
	data, ok := p.files[at]
	if !ok {
		return errors.New("FTP RETR: 550 No such file.")
	}
	_, err := w.Write(data)
	return err
}

func hashOf(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// phoneFileStore is a store on a phone with one file card f1, its updates run when the test says.
func phoneFileStore(t *testing.T, name string, card []byte, served []byte) (*Store, *fakeNative, *phoneFiles, chan func()) {
	t.Helper()
	t.Setenv("HOME", t.TempDir()) // the fetch cache (os.UserCacheDir) is the test's
	native := &fakeNative{ready: true}
	s, _ := nativeStore(t, "https://docs.example/start", native)
	src := &phoneFiles{cookieSource: s.src.(*cookieSource), files: map[string][]byte{}}
	ws := s.paneWorkspace()
	src.files["/"+ws+"/"+name] = served
	s.src = src
	updates := make(chan func(), 4)
	s.update = func(fn func()) { updates <- fn }
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: "f1", Kind: "browser", Name: name, URL: "file:///store/" + name,
		File: &CardFile{Name: name, Size: float64(len(card)), Hash: hashOf(card)}})
	return s, native, src, updates
}

func drawFile(s *Store) {
	v := s.openCast("f1", "", nil)
	ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 390, 600) }, 390, 600, 1)
}

// Owner 12-15: a file of the Shelf opens at once on a phone, its bytes over the FTP door.
func TestAPhoneOpensAPageFileFromTheShelfAtOnce(t *testing.T) {
	page := []byte("<!doctype html><title>rover</title><p>rover composer v2</p>")
	s, native, src, updates := phoneFileStore(t, "rover-composer-v2.html", page, page)
	drawFile(s)
	if len(native.shown) != 0 {
		t.Fatalf("a page showed before its bytes came: %+v", native.shown)
	}
	(<-updates)() // the fetch answers
	drawFile(s)
	if len(native.shown) == 0 || native.shown[len(native.shown)-1].HTML != string(page) {
		t.Fatalf("the fetched page was not given to the web view: %+v", native.shown)
	}
	if want := "/" + s.paneWorkspace() + "/rover-composer-v2.html"; len(src.fetched) != 1 || src.fetched[0] != want {
		t.Fatalf("fetched %v, want once %s", src.fetched, want)
	}
	// Kept: drawn again, it is not fetched again.
	drawFile(s)
	if len(src.fetched) != 1 {
		t.Fatalf("fetched again: %v", src.fetched)
	}
	if at, _ := fetchedPath(hashOf(page), "rover-composer-v2.html"); !fileHolds(at, page) {
		t.Fatal("the fetched bytes were not kept for Share")
	}
}

func TestBytesThatAreNotTheCardsAreNotShown(t *testing.T) {
	card := []byte("<p>the card's page</p>")
	s, native, _, updates := phoneFileStore(t, "notes.html", card, []byte("<p>another page, same name</p>"))
	drawFile(s)
	(<-updates)()
	drawFile(s)
	if len(native.shown) != 0 {
		t.Fatalf("bytes of another file were shown: %+v", native.shown)
	}
	if got := s.fileFetches[hashOf(card)]; got == nil || got.phase != "failed" || !strings.Contains(got.why, "other bytes") {
		t.Fatalf("the card does not say why: %+v", got)
	}
}

func TestAFileNoWebViewShowsKeepsItsFace(t *testing.T) {
	apk := []byte("PK\x03\x04 an apk")
	s, native, src, updates := phoneFileStore(t, "app-release.apk", apk, apk)
	drawFile(s)
	select {
	case <-updates:
		t.Fatal("an APK was fetched to show")
	default:
	}
	if len(native.shown) != 0 || len(src.fetched) != 0 {
		t.Fatalf("an APK went to the web view: %+v %v", native.shown, src.fetched)
	}
}

func TestTheFilePillTurnsTheCardToItsFaceAndViewBack(t *testing.T) {
	page := []byte("<p>x</p>")
	s, native, _, updates := phoneFileStore(t, "x.html", page, page)
	drawFile(s)
	(<-updates)()
	s.setFileFace("f1", true)
	native.shown = nil
	drawFile(s)
	if len(native.shown) != 0 {
		t.Fatal("the face was asked for, the page still showed")
	}
	s.setFileFace("f1", false)
	drawFile(s)
	if len(native.shown) == 0 {
		t.Fatal("View did not bring the page back")
	}
}

// A file kept in this machine's own store goes to the system by the hand a fetched one does: a
// press on Open shows what the system would run in its folder, and never runs it.
func TestOpenOnThisMachinesOwnFileGoesByTheSameHand(t *testing.T) {
	s, _ := nativeStore(t, "https://docs.example/start", &fakeNative{ready: true})
	if !s.fileHere() {
		t.Fatal("the fixture is not the machine that holds the file")
	}
	const at = "/nowhere/setup.command"
	card := Card{ID: "f1", Kind: "browser", Name: "setup.command", URL: "file://" + at,
		File: &CardFile{Name: "setup.command", Size: 8, Hash: hashOf([]byte("#!/bin/sh"))}}
	handed := make(chan string, 1)
	was := handFile
	handFile = func(here pulled, name string) { handed <- here.path + "|" + name }
	t.Cleanup(func() { handFile = was })
	tt := ui.NewTester(func(c *ui.Context) { s.fileFace(c, InkOf(s.Skin, false), &card, 320, 200) }, 320, 200)
	if err := tt.Click("Open"); err != nil {
		t.Fatalf("Open: %v\n%q", err, tt.Texts())
	}
	select {
	case h := <-handed:
		if h != at+"|setup.command" {
			t.Fatalf("handed %q", h)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Open did not go by handFile: a file the system runs would have been run")
	}
	if !runsWhenOpened(card.File.Name) {
		t.Fatal("the fixture's file is not one the system runs")
	}
}

// On the machine that holds it, the file itself goes to the card's web view.
func TestTheMachineOpensItsOwnFileInTheCard(t *testing.T) {
	native := &fakeNative{ready: true}
	s, _ := nativeStore(t, "https://docs.example/start", native)
	dir := t.TempDir()
	at := filepath.Join(dir, "report.html")
	if err := os.WriteFile(at, []byte("<p>r</p>"), 0o644); err != nil {
		t.Fatal(err)
	}
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: "f1", Kind: "browser", Name: "report.html", URL: "file://" + at,
		File: &CardFile{Name: "report.html", Size: 8, Hash: hashOf([]byte("<p>r</p>"))}})
	drawFile(s)
	if len(native.shown) == 0 || native.shown[0].URL != "file://"+at || native.shown[0].HTML != "" {
		t.Fatalf("the local file was not opened in the card: %+v", native.shown)
	}
}

func TestFilePageSetsPicturesAndTextInAPage(t *testing.T) {
	if fileViewKind("a.PNG") != "image" || fileViewKind("r.htm") != "html" || fileViewKind("log.txt") != "text" || fileViewKind("m.gguf") != "" {
		t.Fatal("kinds")
	}
	if p := filePage("image", "a.png", []byte{1, 2}); !strings.Contains(p, "data:image/png;base64,AQI=") {
		t.Fatalf("picture: %s", p)
	}
	if p := filePage("text", "a.txt", []byte("<script>x</script>")); strings.Contains(p, "<script>x") || !strings.Contains(p, "&lt;script&gt;") {
		t.Fatalf("text not escaped: %s", p)
	}
}

// A picture is shown under its own type whatever the system says of its extension: the system's
// word is another program's to change (the registry of a Windows PC), and a web view draws an SVG
// under image/svg+xml alone.
func TestAPictureIsShownUnderItsOwnTypeWhateverTheSystemSays(t *testing.T) {
	// What an installed program can write of .svg, as Go's mime takes it from the registry.
	if err := mime.AddExtensionType(".svg", "text/xml"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = mime.AddExtensionType(".svg", "image/svg+xml") })
	own := map[string]string{
		"a.svg": "image/svg+xml", "a.PNG": "image/png", "a.jpg": "image/jpeg", "a.jpeg": "image/jpeg", "a.gif": "image/gif",
		"a.webp": "image/webp", "a.bmp": "image/bmp", "a.ico": "image/x-icon", "a.avif": "image/avif",
	}
	for name, want := range own {
		if fileViewKind(name) != "image" {
			t.Errorf("%s is not shown as a picture", name)
		}
		if p := filePage("image", name, []byte{1, 2}); !strings.Contains(p, "data:"+want+";base64,AQI=") {
			t.Errorf("%s: no %s in %s", name, want, p)
		}
	}
	// A file that is no picture keeps the system's word.
	if got := fileType("notes.css"); !strings.HasPrefix(got, "text/css") {
		t.Errorf("a file that is no picture: %q", got)
	}
}

func fileHolds(at string, want []byte) bool {
	got, err := os.ReadFile(at)
	return err == nil && string(got) == string(want)
}

func TestASealedPageHasTheNetworkOffInItsHead(t *testing.T) {
	got := withNetworkOff("<!doctype html><title>x</title><p>hi")
	if !strings.HasPrefix(got, "<!doctype html>"+pageNetworkOff) {
		t.Fatalf("policy not after the doctype: %q", got)
	}
	if got := withNetworkOff("<p>hi"); !strings.HasPrefix(got, pageNetworkOff) {
		t.Fatalf("policy missing: %q", got)
	}
	for _, want := range []string{"default-src 'none'", "form-action 'none'", "base-uri 'none'", "img-src data: blob:"} {
		if !strings.Contains(pageNetworkOff, want) {
			t.Fatalf("policy lacks %q", want)
		}
	}
}

// A page fetched to a phone for a card someone else sent is given sealed; the owner's own as it is.
func TestAPhoneSealsAForeignPageAndNotTheOwnersOwn(t *testing.T) {
	page := []byte("<!doctype html><p>quote</p>")
	s, native, _, updates := phoneFileStore(t, "quote.html", page, page)
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].File != nil {
			s.Workspace.Nodes[i].Artifact = &CardArtifact{ID: "a_1", Version: 1, From: "remote"}
		}
	}
	drawFile(s)
	(<-updates)()
	drawFile(s)
	if len(native.shown) == 0 {
		t.Fatal("nothing shown")
	}
	last := native.shown[len(native.shown)-1]
	if !last.Sealed || !strings.Contains(last.HTML, pageNetworkOff) || !strings.Contains(last.HTML, "<p>quote</p>") {
		t.Fatalf("a foreign page was not sealed: %+v", last)
	}
}

func TestAPageFromSomeoneElseOpensWithTheNetworkOffAndOursFromDisk(t *testing.T) {
	ours := &Card{ID: "c1", Artifact: &CardArtifact{ID: "a_1", Version: 1}}
	theirs := &Card{ID: "c2", Artifact: &CardArtifact{ID: "a_2", Version: 1, From: "remote"}}
	if foreignPage(ours, "html", false) || !foreignPage(theirs, "html", false) || foreignPage(theirs, "image", false) || foreignPage(&Card{ID: "c3"}, "html", false) {
		t.Fatal("foreign pages misread")
	}
	// In a room member's app every page is the room's, none the member's own.
	if !foreignPage(ours, "html", true) || !foreignPage(&Card{ID: "c3"}, "html", true) {
		t.Fatal("a member's pages were not sealed")
	}
	reads := 0
	read := func(string) ([]byte, error) { reads++; return []byte("<!doctype html><p>quote</p>"), nil }
	var cache pageCache
	for i := 0; i < 3; i++ {
		page, err := cache.of("h1", func() (string, error) { return foreignPageOf("/x/quote.html", "quote.html", read) })
		if err != nil || !strings.Contains(page, pageNetworkOff) || !strings.Contains(page, "<p>quote</p>") {
			t.Fatalf("page %q err %v", page, err)
		}
	}
	if reads != 1 {
		t.Fatalf("read the file %d times, want once", reads)
	}
}
