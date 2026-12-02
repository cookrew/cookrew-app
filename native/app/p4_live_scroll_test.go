package app

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// seedScreen is a screen that keeps what it was fed and says how much history it holds.
type seedScreen struct {
	mu      sync.Mutex
	fed     strings.Builder
	history int
	cols    int
}

func (s *seedScreen) View(c *ui.Context, _ string) ui.Element { return ui.Box(c) }
func (s *seedScreen) Resize(cols, _ int)                      { s.mu.Lock(); s.cols = cols; s.mu.Unlock() }
func (s *seedScreen) Size() (int, int)                        { return s.cols, 24 }
func (s *seedScreen) Text() string                            { s.mu.Lock(); defer s.mu.Unlock(); return s.fed.String() }
func (s *seedScreen) Close()                                  {}
func (s *seedScreen) HistoryRows() int                        { s.mu.Lock(); defer s.mu.Unlock(); return s.history }
func (s *seedScreen) setHistory(n int)                        { s.mu.Lock(); s.history = n; s.mu.Unlock() }

type seedAsk struct {
	stream, nonce string
	lines         int
}

// seedSource is the daemon's pty:seed: each ask recorded; answered ok unless refusing.
type seedSource struct {
	*accountSource
	asks   chan seedAsk
	refuse bool
	stream source.PtyStream
	ready  chan struct{}
}

func (s *seedSource) Attach(ctx context.Context, _ string, ps source.PtyStream) {
	s.stream = ps
	close(s.ready)
	<-ctx.Done()
}

func (s *seedSource) Seed(_ context.Context, _, stream, nonce string, lines int) (bool, error) {
	s.asks <- seedAsk{stream, nonce, lines}
	return !s.refuse, nil
}

func seedRig(t *testing.T, refuse bool) (*liveTerm, *seedSource, *seedScreen) {
	t.Helper()
	saved := [4]time.Duration{p4SeedRefresh, p4ResizeAsk[0], p4ResizeAsk[1], p4ResizeTake}
	p4SeedRefresh, p4ResizeAsk, p4ResizeTake = 200*time.Millisecond, [2]time.Duration{100 * time.Millisecond, 300 * time.Millisecond}, 600*time.Millisecond
	t.Cleanup(func() {
		p4SeedRefresh, p4ResizeAsk, p4ResizeTake = saved[0], [2]time.Duration{saved[1], saved[2]}, saved[3]
	})
	src := &seedSource{accountSource: &accountSource{fx: loadFixture(t)}, asks: make(chan seedAsk, 16), refuse: refuse, ready: make(chan struct{})}
	scr := &seedScreen{}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	lt := openTermWith(ctx, src, "t1", InkOf("ink", false), "ink", time.Time{}, make(chan termKeys, 64), func() {},
		func(conn *termConn, _ *TermThemeT, _ func()) (screen, error) {
			go func() {
				buf := make([]byte, 4096)
				for {
					n, err := conn.Read(buf)
					scr.mu.Lock()
					scr.fed.Write(buf[:n])
					scr.mu.Unlock()
					if err != nil {
						return
					}
				}
			}()
			return scr, nil
		})
	t.Cleanup(lt.Close)
	<-src.ready
	return lt, src, scr
}

func nextAsk(t *testing.T, src *seedSource, what string) seedAsk {
	t.Helper()
	select {
	case a := <-src.asks:
		return a
	case <-time.After(3 * time.Second * testSlow):
		t.Fatalf("no seed asked: %s", what)
	}
	return seedAsk{}
}

func noAsk(t *testing.T, src *seedSource, within time.Duration, what string) {
	t.Helper()
	select {
	case a := <-src.asks:
		t.Fatalf("asked %+v: %s", a, what)
	case <-time.After(within):
	}
}

func fedHas(t *testing.T, scr *seedScreen, want string, has bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second * testSlow)
	for {
		if strings.Contains(scr.Text(), want) == has {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("screen fed %q: has %q = %v, want %v", scr.Text(), want, !has, has)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// A5 · live-scroll.ts over pty:seed: the open view asks for its history (1000
// lines on the desktop) and takes the seed at its width; a seed built at
// another width is refused and asked again; a width change asks again; a seed
// under a reader scrolled up is refused (taken shortly after a width change);
// with no history the wheel waits for one instead of scrolling.
func TestP4LiveViewSeedsItsHistory(t *testing.T) {
	lt, src, scr := seedRig(t, false)
	src.stream.OnHello(source.Hello{Cols: 80, Rows: 24})

	first := nextAsk(t, src, "the opened view")
	if first.lines != 1000 || first.nonce == "" {
		t.Fatalf("first ask %+v", first)
	}
	// Built at another width: dropped, and asked again.
	src.stream.OnData("WIDE-HISTORY" + p4SeedString(first.nonce, 100))
	again := nextAsk(t, src, "after a seed at another width")
	fedHas(t, scr, "WIDE-HISTORY", false)
	// At its width: taken; the view is seeded and asks no more.
	scr.setHistory(500)
	src.stream.OnData("OLD-LINES\r\n" + p4SeedString(again.nonce, 80))
	fedHas(t, scr, "OLD-LINES", true)
	noAsk(t, src, 600*time.Millisecond, "a seeded view at the foot")

	// The wheel scrolls the local history (the terminal's own), and the place is kept.
	if lt.p4Wheel(-3) {
		t.Fatal("the wheel was held over a seeded history")
	}
	// Another width: asked at the first beat, and the seed taken though scrolled up.
	src.stream.OnHello(source.Hello{Cols: 100, Rows: 24})
	widened := nextAsk(t, src, "after a width change")
	src.stream.OnData("REFLOWED\r\n" + p4SeedString(widened.nonce, 100))
	fedHas(t, scr, "REFLOWED", true)

	// Later, scrolled up: a seed is refused to keep the reader's place.
	time.Sleep(700 * time.Millisecond)
	lt.p4Wheel(-5)
	src.stream.OnData("UNDER-THE-READER" + p4SeedString("late", 100))
	fedHas(t, scr, "UNDER-THE-READER", false)
	// Typing brings the view to its foot: the same seed is taken then.
	(*termConn)(lt).Write([]byte("x"))
	src.stream.OnData("AT-THE-FOOT" + p4SeedString("late", 100))
	fedHas(t, scr, "AT-THE-FOOT", true)

	// The history wiped (a replay put the view back on the alternate screen):
	// the wheel waits for a seed and asks for one.
	scr.setHistory(0)
	for len(src.asks) > 0 {
		<-src.asks
	}
	if !lt.p4Wheel(-3) {
		t.Fatal("the wheel scrolled a screen with no history")
	}
	if a := nextAsk(t, src, "the wheel over no history"); a.nonce == "" {
		t.Fatal("no nonce")
	}
}

// Three refusals before any seed: the pane keeps the wheel, and nothing is asked again.
func TestP4LiveViewWithoutHistory(t *testing.T) {
	lt, src, _ := seedRig(t, true)
	src.stream.OnHello(source.Hello{Cols: 80, Rows: 24})
	for i := 0; i < 3; i++ {
		nextAsk(t, src, "a refused seed, asked again")
	}
	deadline := time.Now().Add(2 * time.Second * testSlow)
	for {
		lt.mu.Lock()
		gaveUp := lt.seed.unsupported
		lt.mu.Unlock()
		if gaveUp {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("never gave the wheel back")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if lt.p4Wheel(-3) {
		t.Fatal("the wheel held for a pane with no history")
	}
	noAsk(t, src, 600*time.Millisecond, "after the pane said no three times")
}

// The marker: its nonce and width.
func TestP4SeedMarker(t *testing.T) {
	if n, c, ok := p4SeedOf("abc\x1b]777;cookrew-seed;k1-x9;132\x07"); !ok || n != "k1-x9" || c != 132 {
		t.Fatalf("%q %d %v", n, c, ok)
	}
	if n, c, ok := p4SeedOf("\x1b]777;cookrew-seed;k2\x07"); !ok || n != "k2" || c != 0 {
		t.Fatalf("no width: %q %d %v", n, c, ok)
	}
	if _, _, ok := p4SeedOf("plain output"); ok {
		t.Fatal("no marker read as one")
	}
}
