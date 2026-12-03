package shell

import (
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"testing"
)

// A file: link opens the types canonicalExternalUrl opens
// (src/shared/external-url.ts · RENDERABLE_FILE_TYPES), read from its source as
// core/daemon's TestTheShellVariableIsTheOneTheShimReads reads the shim's. A type
// added there fails this test until it is added to documentTypes too, by someone
// who has asked what Windows does with it (to Windows, .js is a script it runs).
func TestTheFileTypesAreTheOnesExternalURLsOpen(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "src", "shared", "external-url.ts"))
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`(?s)RENDERABLE_FILE_TYPES\s*=\s*new Set\(\[(.*?)\]\)`).FindSubmatch(src)
	if m == nil {
		t.Fatal("external-url.ts no longer lists RENDERABLE_FILE_TYPES in one Set: change this test with it")
	}
	var ts []string
	for _, q := range regexp.MustCompile(`'([^']*)'`).FindAllSubmatch(m[1], -1) {
		ts = append(ts, string(q[1]))
	}
	slices.Sort(ts)
	if app := slices.Sorted(maps.Keys(documentTypes)); len(ts) == 0 || !reflect.DeepEqual(ts, app) {
		t.Fatalf("canonicalExternalUrl opens %q, the app %q", ts, app)
	}
}
