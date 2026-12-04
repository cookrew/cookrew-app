package app

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// THE KEY LANE KEEPS THE RENDERER'S BOUNDARIES (the 0.7.4 gate, 12-03:
// TestGlobalPromptWorks "waiting for the keys" at load 30+). runKeys joins what
// waits in the lane into one write, as raw-input-queue.ts does, but the TS lane
// never joins across a chunk that carries an Enter or a lone Esc (goesAlone) and
// the Go lane did: with its goroutine scheduled after the tray's Esc and paste were
// both queued, they left as one write, "\x1b\x1b[200~…", neither an Escape nor a
// bracketed paste. Each case here is queued whole before the lane starts — the
// latest a loaded machine can run it — and is what the TS lane would send.
func TestP2KeyLaneKeepsItsBoundaries(t *testing.T) {
	type key struct{ id, data string }
	paste := "\x1b[200~line one\nline two\x1b[201~"
	cases := []struct {
		name string
		in   []key
		want []string
	}{
		{"an Esc, then a paste", []key{{"t", "\x1b"}, {"t", paste}}, []string{"t:\x1b", "t:" + paste}},
		{"keys join", []key{{"t", "a"}, {"t", "b"}, {"t", "c"}}, []string{"t:abc"}},
		{"words, then their Enter", []key{{"t", "ship it"}, {"t", "\r"}}, []string{"t:ship it", "t:\r"}},
		{"a chunk with a line in it", []key{{"t", "a"}, {"t", "b\nc"}, {"t", "d"}}, []string{"t:a", "t:b\nc", "t:d"}},
		{"an Esc between keys", []key{{"t", "a"}, {"t", "\x1b"}, {"t", "b"}}, []string{"t:a", "t:\x1b", "t:b"}},
		{"two Escs", []key{{"t", "\x1b"}, {"t", "\x1b"}}, []string{"t:\x1b", "t:\x1b"}},
		{"an arrow is a key like any other", []key{{"t", "a"}, {"t", "\x1b[A"}, {"t", "b"}}, []string{"t:a\x1b[Ab"}},
		{"terminals keep their order", []key{{"t1", "a"}, {"t2", "b"}, {"t1", "c"}}, []string{"t1:a", "t2:b", "t1:c"}},
		{"an Enter, then another terminal", []key{{"t1", "a"}, {"t1", "\r"}, {"t2", "b"}, {"t2", "c"}}, []string{"t1:a", "t1:\r", "t2:bc"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			src := &accountSource{}
			in := make(chan termKeys, len(tc.in))
			queued := 0
			for _, k := range tc.in {
				in <- termKeys{id: k.id, data: k.data}
				queued += len(k.data)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			go runKeys(ctx, src, in)
			sent := func() (writes []string, bytes int) {
				src.mu.Lock()
				defer src.mu.Unlock()
				for _, w := range src.typed {
					_, data, _ := strings.Cut(w, ":")
					bytes += len(data)
				}
				return append([]string(nil), src.typed...), bytes
			}
			for deadline := time.Now().Add(5 * time.Second * testSlow); ; time.Sleep(time.Millisecond) {
				if writes, bytes := sent(); len(in) == 0 && bytes == queued {
					if strings.Join(writes, "|") != strings.Join(tc.want, "|") {
						t.Fatalf("sent %q, want %q", writes, tc.want)
					}
					return
				}
				if time.Now().After(deadline) {
					writes, _ := sent()
					t.Fatalf("the lane did not send everything: %q", writes)
				}
			}
		})
	}
}

// The rule is the renderer's (raw-input-queue.ts · goesAlone): if it changes there,
// p2KeysGoAlone changes with it.
func TestP2KeyLaneRuleIsTheRenderers(t *testing.T) {
	ts, err := os.ReadFile(filepath.Join("..", "..", "src", "renderer", "src", "raw-input-queue.ts"))
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range []string{
		`const carriesEnter = (chunk: string): boolean => chunk.includes('\r') || chunk.includes('\n')`,
		`const goesAlone = (chunk: string): boolean => carriesEnter(chunk) || chunk === '\x1b'`,
	} {
		if !strings.Contains(string(ts), line) {
			t.Errorf("raw-input-queue.ts no longer says %s", line)
		}
	}
	for data, alone := range map[string]bool{"\x1b": true, "\r": true, "a\nb": true, "x\r": true, "\x1b[A": false, "ab": false, "\x1b\x1b": false, "": false} {
		if p2KeysGoAlone(data) != alone {
			t.Errorf("p2KeysGoAlone(%q) = %v", data, !alone)
		}
	}
}
