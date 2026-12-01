package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os/exec"
	"reflect"
	"testing"
)

// askTeamsOracle runs parity/oracle/teams.mjs over calls; each answer is the
// raw {out} or {throws}.
type teamsAnswer struct {
	Out    json.RawMessage `json:"out"`
	Throws *string         `json:"throws"`
}

func askTeamsOracle(t *testing.T, calls []oracleCall) []teamsAnswer {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	var in bytes.Buffer
	for _, c := range calls {
		line, err := json.Marshal(c)
		if err != nil {
			t.Fatal(err)
		}
		in.Write(append(line, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/teams.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("oracle: %v\n%s", err, stderr.String())
	}
	var answers []teamsAnswer
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	for sc.Scan() {
		var a teamsAnswer
		if err := json.Unmarshal(sc.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		answers = append(answers, a)
	}
	if len(answers) != len(calls) {
		t.Fatalf("oracle answered %d of %d", len(answers), len(calls))
	}
	return answers
}

// teamsCase is one call and how to check our answer against the oracle's:
// the oracle's JSON is decoded into the type of ours, then compared.
type teamsCase struct {
	call   oracleCall
	ours   any
	throws bool // ours panicked (the TS threw)
}

func checkTeams(t *testing.T, cases []teamsCase) {
	t.Helper()
	calls := make([]oracleCall, len(cases))
	for i, c := range cases {
		calls[i] = c.call
	}
	answers := askTeamsOracle(t, calls)
	bad := 0
	for i, c := range cases {
		a := answers[i]
		if c.throws || a.Throws != nil {
			if c.throws != (a.Throws != nil) {
				t.Errorf("%s%v: ours throws=%v, oracle %s", c.call.Fn, jsonOf(c.call.Args), c.throws, jsonOf(a.Throws))
				bad++
			}
			continue
		}
		want := reflect.New(reflect.TypeOf(c.ours))
		if err := json.Unmarshal(a.Out, want.Interface()); err != nil {
			t.Errorf("%s: decode %s: %v", c.call.Fn, a.Out, err)
			bad++
			continue
		}
		if !reflect.DeepEqual(c.ours, want.Elem().Interface()) {
			t.Errorf("%s%s\n got %s\nwant %s", c.call.Fn, jsonOf(c.call.Args), jsonOf(c.ours), a.Out)
			bad++
		}
		if bad > 20 {
			t.Fatal("too many differences")
		}
	}
	t.Logf("%d cases", len(cases))
}

func jsonOf(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// tryCall runs fn, reporting a panic as a throw.
func tryCall[T any](fn func() T) (out T, threw bool) {
	defer func() {
		if recover() != nil {
			threw = true
		}
	}()
	return fn(), false
}

// awkward words: non-ASCII that trips case maps, UTF-16 lengths and trims.
var awkward = []string{"", "İstanbul", "中文团队", "🧑‍🍳 crew", "a\u00a0b", "  spaced  ", "x\ny\tz", "Ünïcode", "@bob", "research-crew", "😀😀😀😀😀😀😀😀"}
