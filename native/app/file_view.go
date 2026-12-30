package app

import (
	"context"
	"encoding/base64"
	"errors"
	"html"
	"mime"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	mygo "github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// A FILE OPENS WHERE IT IS PRESSED (owner 12-15: 「SHELF在手机上支持直接打开，不要这种还要
// 过渡一下的交互…协议层走开发好的ftps」). A file artifact a web view can show (a page, a
// picture, text) shows itself in its card at once, no face with Open/Get it first:
//
//   - on the machine that holds it, its file in the card's web view;
//   - on a phone, its bytes streamed from the machine over the sealed link
//     (file_pull.go), checked against the card's sha256, kept in the cache, and
//     given to the web view whole (Android's web view opens no file:// of the
//     app's cache). The card says how far the fetch is.
//
// Anything else (an APK, a model, an archive) keeps its face: what to do with it
// is the system's. The face stays one press away (the file pill over the page).

// fileViewMax is the most a phone fetches to show in a card; bigger files keep their face.
const fileViewMax = 25 << 20

// pictureType is the media type of a picture a card shows, by its name, or "". They are named
// here and not asked of the system: what the system says of an extension is another program's
// to change (on Windows it is the registry), and a web view draws an SVG under its own type alone.
func pictureType(name string) string {
	switch strings.ToLower(strings.TrimPrefix(filepath.Ext(name), ".")) {
	case "svg":
		return "image/svg+xml"
	case "png":
		return "image/png"
	case "jpg", "jpeg":
		return "image/jpeg"
	case "gif":
		return "image/gif"
	case "webp":
		return "image/webp"
	case "bmp":
		return "image/bmp"
	case "ico":
		return "image/x-icon"
	case "avif":
		return "image/avif"
	}
	return ""
}

// fileType is a file's media type by its name: a picture's own (pictureType), the system's
// word for anything else, "" where it has none.
func fileType(name string) string {
	if mt := pictureType(name); mt != "" {
		return mt
	}
	return mime.TypeByExtension(strings.ToLower(filepath.Ext(name)))
}

// fileViewKind is how a file shows in its card: "html", "image", "text", or "" (its face).
func fileViewKind(name string) string {
	if pictureType(name) != "" {
		return "image"
	}
	switch strings.ToLower(strings.TrimPrefix(filepath.Ext(name), ".")) {
	case "html", "htm", "xhtml":
		return "html"
	case "txt", "md", "markdown", "json", "log", "csv", "tsv", "yaml", "yml", "toml", "xml", "ini", "conf",
		"go", "ts", "tsx", "js", "mjs", "jsx", "py", "sh", "rs", "java", "kt", "swift", "c", "h", "cpp", "css", "sql", "diff", "patch":
		return "text"
	}
	return ""
}

// fileFetch is one fetch of a file's bytes to this device: loading, then where
// they are kept (and the page a card shows them as), or why not.
type fileFetch struct {
	phase string // "loading", "ready", "failed"
	path  string // the bytes on this device, once ready
	page  string // what a card that shows the file gives its web view
	paged bool   // page was made of the bytes (an empty page is a page too)
	why   string
	size  int64
	done  atomic.Int64 // bytes here so far, written by the fetch as they land
	hand  bool         // asked for by a press: handed to the system when it is here
	// sealedPage is page with the network off (withNetworkOff), made the first time a foreign card shows it.
	sealedPage string
	sealedMade bool
}

// sealed is the page with the network off, made once (UI thread).
func (f *fileFetch) sealed() string {
	if !f.sealedMade {
		f.sealedPage, f.sealedMade = withNetworkOff(f.page), true
	}
	return f.sealedPage
}

// fileProgressEvery is how often a card draws a running fetch's progress.
const fileProgressEvery = 150 * time.Millisecond

// progressWords is how far a fetch is: "3.1 MB of 12 MB".
func (f *fileFetch) progressWords() string {
	if f.size <= 0 {
		return fileSizeWords(float64(f.done.Load()))
	}
	return fileSizeWords(float64(min(f.done.Load(), f.size))) + " of " + fileSizeWords(float64(f.size))
}

// part is how far a fetch is, 0 to 1.
func (f *fileFetch) part() float32 {
	if f.size <= 0 {
		return 0
	}
	return float32(min(f.done.Load(), f.size)) / float32(f.size)
}

// fileProgressBar is a running fetch's bar, width wide.
func fileProgressBar(c *ui.Context, k Ink, f *fileFetch, width float32) {
	c.After(fileProgressEvery)
	ui.Box(c).Size(width, 4).Radius(k.R(2)).Background(k.Rule).Clip().Label("Fetched " + f.progressWords()).Children(func() {
		ui.Box(c).Size(width*f.part(), 4).Radius(k.R(2)).Background(k.Ink)
	})
}

// fileView draws a file card w×h: its content where it can show it, else its face.
func (s *Store) fileView(c *ui.Context, k Ink, card *Card, w, h float32) {
	f := card.File
	kind := fileViewKind(f.Name)
	if kind == "" || s.Native == nil || f.Size > fileViewMax || s.fileFaceOn[card.ID] {
		// Where no page is shown in a card (the console in a browser), a game's ticket still opens its table: in a tab of its own.
		if s.Native == nil && !s.fileFaceOn[card.ID] && s.ticketFace(c, k, card, kind, w, h) {
			return
		}
		s.fileFace(c, k, card, w, h)
		return
	}
	over := func() { s.filePill(c, k, card.ID, w) }
	// A ticket whose table the card carries shows that table at once: nothing is fetched first.
	if to := ticketNamed(card, kind); to != "" {
		if !s.Native.Show(c, NativeCard{ID: card.ID, URL: to}, w, h, k.R(10), s.pagesHeld(), over) {
			nativeLoading(c, k, w, h)
		}
		return
	}
	if s.fileHere() {
		local := localFileOf(card)
		if local == "" {
			s.fileFace(c, k, card, w, h)
			return
		}
		u := url.URL{Scheme: "file", Path: local}
		nc := NativeCard{ID: card.ID, URL: u.String()}
		// A page someone else sent (an outside harness, a room member's agent) runs with the network off here
		// too: given whole, under the policy, never opened from disk where it could reach out.
		if to := ticketOf(card, kind, func() string { return fileHead(local) }); to != "" {
			nc = NativeCard{ID: card.ID, URL: to}
		} else if foreignPage(card, kind, s.member != nil) {
			page, err := foreignPages.of(f.Hash, func() (string, error) { return foreignPageOf(local, f.Name, os.ReadFile) })
			if err != nil {
				s.fileFace(c, k, card, w, h)
				return
			}
			nc = NativeCard{ID: card.ID, URL: "about:blank#" + f.Hash, HTML: page, Sealed: true}
		}
		if !s.Native.Show(c, nc, w, h, k.R(10), s.pagesHeld(), over) {
			nativeLoading(c, k, w, h)
		}
		return
	}
	got := s.fetchToShow(card)
	switch got.phase {
	case "ready":
		// Its name is its hash: the same bytes are never loaded twice into one view.
		nc := NativeCard{ID: card.ID, URL: "about:blank#" + f.Hash, HTML: got.page}
		if to := ticketOf(card, kind, func() string { return got.page }); to != "" {
			nc = NativeCard{ID: card.ID, URL: to}
		} else if foreignPage(card, kind, s.member != nil) {
			nc.HTML, nc.URL, nc.Sealed = got.sealed(), "about:blank#sealed-"+f.Hash, true
		}
		if !s.Native.Show(c, nc, w, h, k.R(10), s.pagesHeld(), over) {
			nativeLoading(c, k, w, h)
		}
	case "failed":
		s.fileFace(c, k, card, w, h) // its face says why, and its Get it asks again
	default:
		ui.Box(c).Size(w, h).Radius(k.R(10)).Background(k.Paper2).Clip().Label("Opening " + f.Name).Children(func() {
			ui.Column(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).Gap(6).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Box(c).Size(36, 36).Children(func() { At(k.CrGlyph(c, "attach", k.Muted, 22), 7, 7) })
				ui.Text(c, f.Name).Font(Mono).FontSize(12).FontWeight(600).TextColor(k.Ink).SingleLine().MaxWidth(w - 24)
				ui.Text(c, Caps("opening · "+got.progressWords())).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
				fileProgressBar(c, k, got, min(w-48, 180))
			})
		})
	}
}

// filePill is the corner press over a shown file that turns its card to its face (Save, Send…, Share).
func (s *Store) filePill(c *ui.Context, k Ink, id string, w float32) {
	_ = w
	tapFeel(ui.Box(c.Key("file-pill-"+id)).Absolute().Top(8).Right(8).Size(28, 28).Radius(k.R(14)).Background(k.Paper2).Border(1, k.Rule).
		AlignItems(ui.Center).Justify(ui.Center).ZIndex(3).Focusable().Label("File actions").OnClick(func() { s.setFileFace(id, true) }), k.Ink, k.R(14)).Children(func() {
		At(k.CrGlyph(c, "attach", k.Ink, 14), 7, 7)
	})
}

// setFileFace shows a file card's face (on) or its content again, in a new map.
func (s *Store) setFileFace(id string, on bool) {
	next := make(map[string]bool, len(s.fileFaceOn)+1)
	for key, v := range s.fileFaceOn {
		next[key] = v
	}
	if on {
		next[id] = true
	} else {
		delete(next, id)
	}
	s.fileFaceOn = next
}

// fetchToShow is a phone's fetch of a file card's bytes, started on its first sight.
func (s *Store) fetchToShow(card *Card) *fileFetch {
	got := s.fileFetches[card.File.Hash]
	// Asked for already, and not merely seen in the cache with no page made of it yet.
	if got != nil && got.phase != "" && (got.phase != "ready" || got.paged) {
		return got
	}
	return s.startFetch(card, false)
}

// getFile is the face's Get it: the bytes fetched (again, after a fetch that
// failed) and handed to the system when they are here. A file its card shows
// is only fetched: the card is where it opens.
func (s *Store) getFile(card *Card) {
	f := card.File
	hand := fileViewKind(f.Name) == "" || s.Native == nil || f.Size > fileViewMax || s.fileFaceOn[card.ID]
	if got := s.fileFetches[f.Hash]; got != nil && got.phase == "loading" {
		got.hand = got.hand || hand
		return
	}
	s.startFetch(card, hand)
}

// fetchedFile is what this device holds of a file card: its fetch, and on the
// first look whether an earlier run already kept the bytes.
func (s *Store) fetchedFile(card *Card) *fileFetch {
	f := card.File
	if got := s.fileFetches[f.Hash]; got != nil {
		return got
	}
	got := &fileFetch{size: int64(f.Size)}
	if at, _ := fetchedPath(f.Hash, f.Name); f.Hash != "" {
		if st, err := os.Stat(at); err == nil && st.Mode().IsRegular() && st.Size() == got.size {
			got.phase, got.path = "ready", at
			got.done.Store(got.size)
		}
	}
	s.keepFetch(f.Hash, got)
	return got
}

// fetched is a file's bytes on this device and the page a card shows them as.
type fetched struct {
	pulled
	page string
}

// startFetch fetches a file card's bytes to this device (file_pull.go).
func (s *Store) startFetch(card *Card, hand bool) *fileFetch {
	f := card.File
	got := &fileFetch{phase: "loading", size: int64(f.Size), hand: hand}
	s.keepFetch(f.Hash, got)
	name, kind := f.Name, fileViewKind(f.Name)
	shown := kind != "" && f.Size <= fileViewMax
	pull := filePull{src: s.src, id: card.ID, ws: s.paneWorkspace(), name: name, hash: f.Hash, size: got.size,
		progress: func(done int64) { got.done.Store(done) }}
	later(s, pullTime(got.size), func(ctx context.Context) (fetched, error) {
		here, err := pull.run(ctx)
		if err != nil || !shown {
			return fetched{pulled: here}, err
		}
		data, err := here.bytes()
		if err != nil {
			return fetched{}, err
		}
		return fetched{pulled: here, page: filePage(kind, name, data)}, nil
	}, func(here fetched, err error) {
		if err != nil {
			// Its face shows, with why; its Get it asks again.
			got.phase, got.why = "failed", "Could not open "+name+": "+sayFetchError(err)
			return
		}
		got.phase, got.path, got.page, got.paged = "ready", here.path, here.page, shown
		got.done.Store(got.size)
		if got.hand {
			go handFile(here.pulled, name)
		}
	})
	return got
}

// sayFetchError is a fetch's failure in a sentence's place: no full stop of its own doubled.
func sayFetchError(err error) string {
	if errors.Is(err, context.DeadlineExceeded) {
		return "it took too long"
	}
	return err.Error()
}

// handFile gives a fetched file to the system: a phone's share sheet (Files, a
// messenger, the package installer), a desk's own app for it, the browser's
// download where there is no disk. A file the system would run is shown in its
// folder instead (runsWhenOpened).
var handFile = func(here pulled, name string) {
	switch {
	case here.path == "":
		_ = saveDownload(filepath.Base(name), fileType(name), here.data)
	case onPhone || runsWhenOpened(name):
		_ = shareFile(here.path)
	default:
		_ = mygo.Shell.OpenPath(here.path)
	}
}

// keepFetch notes a fetch by hash, in a new map (the old one may be read elsewhere this frame).
func (s *Store) keepFetch(hash string, f *fileFetch) {
	next := make(map[string]*fileFetch, len(s.fileFetches)+1)
	for key, v := range s.fileFetches {
		next[key] = v
	}
	next[hash] = f
	s.fileFetches = next
}

// errWrongBytes is a fetch whose bytes are not the card's (another file of the same name now).
var errWrongBytes = errors.New("the machine has other bytes under that name now")

// fetchedPath is where keepFetched keeps a file's bytes.
func fetchedPath(hash, name string) (string, error) {
	return filepath.Join(fetchedFolder(), filepath.Base(hash), filepath.Base(name)), nil
}

// fetchedFolder holds every file fetched from a machine.
func fetchedFolder() string {
	dir, err := os.UserCacheDir()
	if err != nil {
		dir = os.TempDir()
	}
	return filepath.Join(dir, "cookrew-files")
}

// makeFetchedFolder makes the folder of the file at, in a folder nobody else of this computer
// enters: an older version left it open to all.
func makeFetchedFolder(at string) error {
	if err := os.MkdirAll(filepath.Dir(at), 0o700); err != nil {
		return err
	}
	return os.Chmod(fetchedFolder(), 0o700)
}

// ForgetFetched removes the files this device fetched and the pages it made to play them: a phone's
// sign-out. They are the person's, and the cache would hold them until the system wants the room.
func ForgetFetched() error {
	err := os.RemoveAll(fetchedFolder())
	if players, perr := playerDir(); perr == nil {
		err = errors.Join(err, os.RemoveAll(players))
	}
	return err
}

// foreignPage is whether a file card's page came from someone else, and so runs sealed (network off, no
// navigation of its own): an artifact marked from an outside harness or a room member's agent, or any page
// a room member's app shows (all of it is the room's, none the member's own). The owner's own agents'
// pages, on the owner's desk and the owner's phone alike, open as they always did.
func foreignPage(card *Card, kind string, member bool) bool {
	return kind == "html" && (member || card.Artifact != nil && card.Artifact.From != "")
}

// pageCache keeps the few foreign pages last shown, by their bytes' hash (UI thread only): a view is built
// every frame, and a page is read from disk once.
type pageCache struct{ held map[string]string }

const pageCacheMost = 8

var foreignPages pageCache

func (c *pageCache) of(hash string, build func() (string, error)) (string, error) {
	if page, ok := c.held[hash]; ok {
		return page, nil
	}
	page, err := build()
	if err != nil {
		return "", err
	}
	if c.held == nil || len(c.held) >= pageCacheMost {
		c.held = map[string]string{}
	}
	c.held[hash] = page
	return page, nil
}

// foreignPageOf is a foreign page read from this disk, with the network off.
func foreignPageOf(path, name string, read func(string) ([]byte, error)) (string, error) {
	data, err := read(path)
	if err != nil {
		return "", err
	}
	return withNetworkOff(filePage("html", name, data)), nil
}

// pageNetworkOff is the policy a fetched page runs under (owner 12-22, decision 4: an artifact's
// script may run, with the network off): it reaches nothing, posts nothing and frames nothing.
//
// Everything is refused by default-src; the page's own inline script and style run, and pictures, fonts
// and sound come only from data: or blob: (made in the page itself). A meta policy cannot stop the page
// leaving: that is the web view's (NativeCard.Sealed refuses every navigation of such a page).
const pageNetworkOff = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; ` +
	`script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; ` +
	`media-src data: blob:; form-action 'none'; base-uri 'none'">` + pageNoPeers

// pageNoPeers takes WebRTC from a sealed page, which no content policy reaches (a STUN request leaves
// over UDP whatever the policy says; WebKit ignores CSP's webrtc directive): the peer-connection
// constructors are made undefined, for good, in the page and in every frame it reaches through an
// element. It runs before anything of the page's own. NoPeersScript is the same as a web view's
// preload for every frame (native_seed.go · sealedHost), which also reaches a frame the page opens by
// index or with srcdoc.
const NoPeersScript = `(()=>{const N=['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel',` +
	`'RTCRtpTransceiver','RTCRtpSender','RTCRtpReceiver','RTCIceTransport','RTCDtlsTransport','RTCSctpTransport'];` +
	`const seal=w=>{try{if(w&&!w.__crSealed){for(const n of N)if(n in w)Object.defineProperty(w,n,{value:undefined,writable:false,configurable:false});` +
	`Object.defineProperty(w,'__crSealed',{value:true});guard(w)}}catch(e){}return w};` +
	`const guard=w=>{for(const C of [w.HTMLIFrameElement,w.HTMLFrameElement,w.HTMLObjectElement,w.HTMLEmbedElement]){if(!C)continue;` +
	`for(const k of ['contentWindow','contentDocument']){const d=Object.getOwnPropertyDescriptor(C.prototype,k);if(!d||!d.get)continue;` +
	`Object.defineProperty(C.prototype,k,{configurable:false,get(){const v=d.get.call(this);if(v)seal(k==='contentWindow'?v:v.defaultView);return v}})}}};` +
	`seal(window)})()`

const pageNoPeers = `<script>` + NoPeersScript + `</script>`

// NetworkOffPage is page as a sealed card shows it, with the network off (withNetworkOff): for the window
// probe that loads it in a real web view (sealprobe_test.go).
func NetworkOffPage(page string) string { return withNetworkOff(page) }

// withNetworkOff puts pageNetworkOff in the page's head: after its doctype, so the page keeps its mode.
func withNetworkOff(page string) string {
	lower := strings.ToLower(strings.TrimLeft(page, " \t\r\n\ufeff"))
	if strings.HasPrefix(lower, "<!doctype") {
		trimmed := strings.TrimLeft(page, " \t\r\n\ufeff")
		if end := strings.IndexByte(trimmed, '>'); end >= 0 {
			return trimmed[:end+1] + pageNetworkOff + trimmed[end+1:]
		}
	}
	return pageNetworkOff + page
}

// filePage is a file as a page the web view loads whole: a page as it is, a
// picture or text set in one.
func filePage(kind, name string, data []byte) string {
	const head = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
	switch kind {
	case "html":
		return string(data)
	case "image":
		mt := fileType(name)
		if mt == "" {
			mt = "application/octet-stream"
		}
		return head + `<title>` + html.EscapeString(name) + `</title><style>html,body{margin:0;height:100%;background:#1b1916}` +
			`img{display:block;width:100%;height:100%;object-fit:contain}</style><img alt="` + html.EscapeString(name) +
			`" src="data:` + mt + `;base64,` + base64.StdEncoding.EncodeToString(data) + `">`
	default:
		return head + `<title>` + html.EscapeString(name) + `</title><style>body{margin:0;background:#fbf8f1;color:#211d17}` +
			`pre{margin:0;padding:12px;white-space:pre-wrap;word-break:break-word;font:13px/1.45 ui-monospace,Menlo,monospace}</style><pre>` +
			html.EscapeString(string(data)) + `</pre>`
	}
}
