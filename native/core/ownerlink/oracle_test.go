package ownerlink

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

// The TypeScript codec (src/main/daemon/owner-link.ts) is the reference:
// what Go writes, TS must read back as the same value, and what TS writes,
// Go must read back as the same value. Skipped where node cannot run it.

// toTagged replaces []byte with {"__b64": …}, the oracle's spelling of bytes.
func toTagged(v any) any {
	switch x := v.(type) {
	case []byte:
		return map[string]any{"__b64": base64.StdEncoding.EncodeToString(x)}
	case []any:
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = toTagged(e)
		}
		return out
	case map[string]any:
		out := map[string]any{}
		for k, e := range x {
			out[k] = toTagged(e)
		}
		return out
	}
	return v
}

func runOracle(t *testing.T, cases []map[string]any) []string {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../../parity/oracle/ownerlink.mjs")
	cmd.Stdin = &in
	var errb bytes.Buffer
	cmd.Stderr = &errb
	out, err := cmd.Output()
	if err != nil {
		if strings.Contains(errb.String(), "ERR_UNKNOWN_FILE_EXTENSION") {
			t.Skip("this node cannot strip TypeScript types")
		}
		t.Fatalf("oracle: %v\n%s", err, errb.String())
	}
	var lines []string
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, MaxLine)
	for sc.Scan() {
		lines = append(lines, sc.Text())
	}
	if len(lines) != len(cases) {
		t.Fatalf("oracle answered %d of %d", len(lines), len(cases))
	}
	return lines
}

var oracleFrames = []map[string]any{
	{"t": "invoke", "id": 7.0, "channel": "state:get", "args": []any{"w1", 3.0, true, nil}},
	{"t": "send", "channel": "pty:write", "args": []any{"t1", []byte("ls -la\r")}},
	{"t": "window", "target": "window", "name": "focus", "args": []any{}},
	{"t": "result", "id": 1.0, "ok": true, "value": map[string]any{"$ref": "x", "nested": map[string]any{"$bytes": "not really"}}},
	{"t": "event", "channel": "pty:data", "args": []any{"t1", []byte{0x1b, '[', '3', '1', 'm', 0xe4, 0xbd, 0xa0}}},
}

func TestOracleGoWritesTSReads(t *testing.T) {
	var cases []map[string]any
	for _, f := range oracleFrames {
		line, err := encodeLine(f)
		if err != nil {
			t.Fatal(err)
		}
		cases = append(cases, map[string]any{"op": "decode", "line": strings.TrimSuffix(string(line), "\n")})
	}
	for i, got := range runOracle(t, cases) {
		var v any
		json.Unmarshal([]byte(got), &v)
		if want := toTagged(oracleFrames[i]); !reflect.DeepEqual(v, want) {
			t.Errorf("frame %d: TS read\n %s\nwant %#v", i, got, want)
		}
	}
}

func TestOracleTSWritesGoReads(t *testing.T) {
	var cases []map[string]any
	for _, f := range oracleFrames {
		cases = append(cases, map[string]any{"op": "encode", "frame": toTagged(f)})
	}
	for i, line := range runOracle(t, cases) {
		v, err := decodeLine([]byte(line))
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(v, oracleFrames[i]) {
			t.Errorf("frame %d: Go read %#v from %s", i, v, line)
		}
	}
}
