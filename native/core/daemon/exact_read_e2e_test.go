//go:build !js && !windows

package daemon

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// TestRealCookrewdExactRead: an agent's turns, and a reply marked read, are one thing from the
// machine's own window and from a paired device, on a real daemon. The window lists a card's
// turns where every device lists them (the session file's stream) and marks the reply it
// names, not whichever is current when the mark arrives: before, it read the tracker's mirror
// and could only mark "the latest".
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./core/daemon -run ExactRead -v
func TestRealCookrewdExactRead(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in harness is a shell script")
	}
	port := 18709
	at := time.Date(2026, 9, 7, 9, 0, 0, 0, time.UTC)
	line := func(v any) string { b, _ := json.Marshal(v); return string(b) }
	stamp := func(ms int) string {
		return at.Add(time.Duration(ms) * time.Millisecond).Format("2006-01-02T15:04:05.000Z")
	}
	ask := func(uuid, text string, ms int) string {
		return line(map[string]any{"type": "user", "uuid": uuid, "timestamp": stamp(ms), "message": map[string]any{"role": "user", "content": text}})
	}
	answer := func(text string, ms int, stop any) string {
		return line(map[string]any{"type": "assistant", "timestamp": stamp(ms),
			"message": map[string]any{"role": "assistant", "content": []map[string]string{{"type": "text", "text": text}}, "stop_reason": stop}})
	}
	transcript := strings.Join([]string{
		ask("u1", "first ask", 0), answer("one", 100, "end_turn"),
		ask("u2", "second ask", 200), answer("two", 300, "end_turn"),
		ask("u3", "third ask", 400), answer("still working", 500, nil),
	}, "\n") + "\n"
	// A stand-in for the harness, first on the daemon's PATH: started as a card starts Claude, it
	// writes the transcript of the session it was given, where Claude keeps a folder's sessions,
	// and waits. The daemon binds the card to that session as it binds a real one.
	owner, ctx, base := ownDoorDaemonWith(t, port, func(base string, opts *Options) {
		bin := filepath.Join(base, "bin")
		written := filepath.Join(base, "transcript.jsonl")
		script := `#!/bin/sh
case " $* " in *" --version "*) echo "2.1.358 (Claude Code)"; exit 0;; esac
sid=""
while [ $# -gt 0 ]; do
  if [ "$1" = "--session-id" ]; then sid="$2"; fi
  shift
done
dir="$HOME/.claude/projects/$(printf %s "$PWD" | sed 's/[^A-Za-z0-9]/-/g')"
mkdir -p "$dir"
if [ -n "$sid" ]; then cp "` + written + `" "$dir/$sid.jsonl"; fi
echo "stand-in harness: session $sid"
exec sleep 600
`
		if err := os.MkdirAll(bin, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(written, []byte(transcript), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(script), 0o700); err != nil {
			t.Fatal(err)
		}
		for i, kv := range opts.Env {
			if strings.HasPrefix(kv, "PATH=") {
				opts.Env[i] = "PATH=" + bin + ":" + strings.TrimPrefix(kv, "PATH=")
			}
		}
	})
	// A workspace with a folder of its own: a card in the home folder waits for the person's trust.
	room := filepath.Join(base, "room")
	if err := os.Mkdir(room, 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.CreateWorkspace(ctx, "Reading room", room, ""); err != nil {
		t.Fatal(err)
	}
	madeRaw, err := owner.CreateTerminal(ctx, map[string]any{"name": "Reader", "preset": "Claude Code", "command": "claude"})
	card := readAs[struct{ ID string }](t, madeRaw, err)
	if card.ID == "" {
		t.Fatalf("an agent card: %s", madeRaw)
	}
	token, err := os.ReadFile(filepath.Join(base, "home", ".cookrew", "pairing-token"))
	if err != nil {
		t.Fatal(err)
	}
	// byDevice is what a paired device reads at the machine's listener, with its token.
	byDevice := func() []source.TurnRecord {
		t.Helper()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/api/terminal/%s/turns", port, card.ID), nil)
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(token)))
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		var out []source.TurnRecord
		if res.StatusCode != 200 || json.Unmarshal(body, &out) != nil {
			t.Fatalf("a device's read: %d %s", res.StatusCode, body)
		}
		return out
	}
	var turns []source.TurnRecord
	for deadline := time.Now().Add(30 * time.Second); len(turns) < 3 && time.Now().Before(deadline); time.Sleep(300 * time.Millisecond) {
		if turns, err = owner.ListTurns(ctx, card.ID); err != nil {
			t.Fatal(err)
		}
	}
	if len(turns) != 3 {
		// Why the card did not start, if it did not: a card that never ran has no session to read.
		check, _ := owner.LaunchCheck(ctx, card.ID)
		t.Fatalf("the window lists %d turns of the transcript's three: %+v\n its launch: %s", len(turns), turns, check)
	}
	same := func(what string) {
		t.Helper()
		window, _ := json.Marshal(turns)
		device, _ := json.Marshal(byDevice())
		if !sameJSON(window, device) {
			t.Fatalf("%s: the window and a device read different turns\n window %s\n device %s", what, window, device)
		}
	}
	same("as written")
	if turns[0].Reply != "one" || turns[1].Reply != "two" || !turns[1].Final || turns[2].Final || turns[1].SeenAt != nil {
		t.Fatalf("the turns: %+v", turns)
	}
	// The end of the ledger alone, as a line of the feed asks for it: the newest two of the three.
	tail, err := owner.ListTurnTail(ctx, card.ID, 2)
	if err != nil || tail.Total != 3 || len(tail.Turns) != 2 || tail.Turns[0].UUID != turns[1].UUID || tail.Turns[1].UUID != turns[2].UUID {
		t.Fatalf("the newest two turns: %+v, %v", tail, err)
	}

	// The second reply is marked read by the window, by name: it and no other.
	if err := owner.ReplySeen(ctx, card.ID, turns[1]); err != nil {
		t.Fatalf("the exact read: %v", err)
	}
	if turns, err = owner.ListTurns(ctx, card.ID); err != nil {
		t.Fatal(err)
	}
	if turns[1].SeenAt == nil || turns[0].SeenAt != nil || turns[2].SeenAt != nil {
		t.Fatalf("after the second reply was read: seen %v %v %v", turns[0].SeenAt != nil, turns[1].SeenAt != nil, turns[2].SeenAt != nil)
	}
	same("after the read")
	// A reply still being written is not one to mark: refused, and nothing is marked in its place.
	if err := owner.ReplySeen(ctx, card.ID, turns[2]); err == nil {
		t.Fatal("a reply still being written was marked read")
	}
	if again, _ := owner.ListTurns(ctx, card.ID); len(again) != 3 || again[2].SeenAt != nil || again[0].SeenAt != nil {
		t.Fatalf("a refused read marked something: %+v", again)
	}
	t.Logf("three turns by either road; the second read at %v, by name", *turns[1].SeenAt)
}
