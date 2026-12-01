package console

import (
	"bufio"
	"encoding/json"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"io"
	"math/rand"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

// oracle runs parity/oracle/console.mjs: the TS answers the Go ports must give.
type oracle struct {
	t   *testing.T
	in  io.WriteCloser
	out *bufio.Reader
}

func newOracle(t *testing.T) *oracle {
	t.Helper()
	cmd := exec.Command("node", "../../parity/oracle/console.mjs")
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	cmd.Stderr = consoletest.LogWriter{T: t}
	if err := cmd.Start(); err != nil {
		t.Skipf("node: %v", err)
	}
	t.Cleanup(func() { in.Close(); cmd.Wait() })
	r := bufio.NewReaderSize(out, 1<<20)
	return &oracle{t, in, r}
}

// ask answers the TS result of fn(args...) as raw JSON.
func (o *oracle) ask(fn string, args ...any) json.RawMessage {
	o.t.Helper()
	q, err := json.Marshal(map[string]any{"fn": fn, "args": args})
	if err != nil {
		o.t.Fatal(err)
	}
	o.in.Write(append(q, '\n'))
	line, err := o.out.ReadBytes('\n')
	if err != nil {
		o.t.Fatalf("oracle: %v", err)
	}
	var a struct{ Out json.RawMessage }
	if json.Unmarshal(line, &a) != nil {
		o.t.Fatalf("oracle said %s", line)
	}
	return a.Out
}

// same compares two JSON values structurally.
func same(a, b json.RawMessage) bool {
	var x, y any
	if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil {
		return false
	}
	return reflect.DeepEqual(x, y)
}

func asJSON(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

// Pieces random strings are made of: the cases that tell JS and Go apart.
var pieces = []string{"a", "Z", "0", "9", "-", "_", ".", "/", "?", "&", "=", "%", "%2f", "%41", "%zz", "+", " ", "\t",
	"\u00a0", "\u3000", "\ufeff", "\u2028", "\u0130", "\u0131", "中文", "工作区", "😀", "👩\u200d💻", "\\", "#", "~", ";", "..", "auth", "complete",
	"d", "w", "a", "api", "~seal", "fleet", "x", "1", "\n", "\"", "\u00e9", "%80", "%e4%b8%ad"}

func rstr(r *rand.Rand, max int) string {
	var b strings.Builder
	for n := r.Intn(max + 1); n > 0; n-- {
		b.WriteString(pieces[r.Intn(len(pieces))])
	}
	return b.String()
}

func pick[T any](r *rand.Rand, xs ...T) T { return xs[r.Intn(len(xs))] }

var someIDs = []string{"1f2e3d4c-5b6a-8798-a9b0-c1d2e3f40516", "1F2E3D4C-5B6A-8798-A9B0-C1D2E3F40516", "00000000-0000-8000-8000-000000000001", "not-an-id", ""}
