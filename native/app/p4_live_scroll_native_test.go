//go:build !js

package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// On MyGo's own terminal (libghostty-vt): a screen on the alternate screen has
// no history; a seed as pty.ts · buildSeededFrame writes it (leave the
// alternate screen, the history, a screen of newlines, the screen painted on
// the normal screen, the marker) leaves the history above the screen, and the
// marker draws nothing.
func TestP4GhosttyKeepsTheSeed(t *testing.T) {
	src := &seedSource{accountSource: &accountSource{fx: loadFixture(t)}, asks: make(chan seedAsk, 16), ready: make(chan struct{})}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	lt := openTermWith(ctx, src, "t1", InkOf("ink", false), "ink", time.Time{}, make(chan termKeys, 64), func() {}, newScreen)
	defer lt.Close()
	if lt.Err != nil {
		t.Skipf("no terminal here: %v", lt.Err)
	}
	<-src.ready
	g := lt.Scr.(*ghostty)
	src.stream.OnHello(source.Hello{Cols: 80, Rows: 24})
	src.stream.OnData("\x1b[?1049h\x1b[2J\x1b[Hherdr screen")
	wait := func(what string, ok func() bool) {
		t.Helper()
		end := time.Now().Add(3 * time.Second * testSlow)
		for !ok() {
			if time.Now().After(end) {
				t.Fatalf("%s: history %d, text %q", what, g.HistoryRows(), g.Text())
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	wait("the alternate screen", func() bool { return strings.Contains(g.Text(), "herdr screen") })
	if n := g.HistoryRows(); n != 0 {
		t.Fatalf("history on the alternate screen: %d", n)
	}
	var b strings.Builder
	b.WriteString("\x1b[?1049l\x1b[H\x1b[2J")
	for i := 0; i < 100; i++ {
		b.WriteString("history line\x1b[0m\r\n")
	}
	b.WriteString(strings.Repeat("\r\n", 24) + "\x1b[H\x1b[2Jherdr screen" + p4SeedString("n1", 80))
	src.stream.OnData(b.String())
	wait("the seed's history", func() bool { return g.HistoryRows() >= 100 })
	if strings.Contains(g.Text(), "cookrew-seed") {
		t.Fatal("the marker was drawn")
	}
	lt.mu.Lock()
	seeded := lt.seed.seeded
	lt.mu.Unlock()
	if !seeded {
		t.Fatal("the seed did not land")
	}
}
