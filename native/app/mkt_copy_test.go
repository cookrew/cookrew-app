package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// mkt-copy.json is the TypeScript tables as they are now: regenerate with
// `node parity/oracle/teams.mjs --write` when this fails.
func TestMktCopyIsCurrent(t *testing.T) {
	a := askTeamsOracle(t, []oracleCall{{"tables", []any{}}})[0]
	var want, got map[string]map[string]string
	if err := json.Unmarshal(a.Out, &want); err != nil {
		t.Fatal(err)
	}
	json.Unmarshal(mktCopyData, &got)
	if !reflect.DeepEqual(got, want) {
		t.Fatal("app/mkt-copy.json differs from the renderer's tables; run node parity/oracle/teams.mjs --write")
	}
}

func TestTeamSheetWordsAreTheRenderers(t *testing.T) {
	re := regexp.MustCompile(`\btsw\("([^"]+)", ("(?:[^"\\]|\\.)*")\)`)
	sources, _ := filepath.Glob("*.go")
	n := 0
	for _, path := range sources {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		src, _ := os.ReadFile(path)
		for _, m := range re.FindAllSubmatch(src, -1) {
			n++
			text, err := strconv.Unquote(string(m[2]))
			if err != nil {
				t.Fatal(err)
			}
			body, err := os.ReadFile(filepath.Join("../../src/renderer/src", string(m[1])))
			if err != nil {
				t.Errorf("%s: no renderer file %s", path, m[1])
			} else if !strings.Contains(string(body), text) {
				t.Errorf("%s: %q is not in %s", path, text, m[1])
			}
		}
	}
	t.Logf("%d words checked", n)
}
