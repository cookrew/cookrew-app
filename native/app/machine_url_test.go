package app

import (
	"os"
	"strings"
	"testing"
)

// cookrew-machine:// is the app's own scheme (machine_url.go): the link names a
// machine and the app goes into it; every other link is the daemon's.
func TestMachineOfURL(t *testing.T) {
	for _, c := range []struct{ raw, id string }{
		{"cookrew-machine://m-1", "m-1"},
		{"cookrew-machine://m-1/api/m/m-1", "m-1"},
		{"cookrew-MACHINE://m-2", "m-2"},
		{"cookrew-machine:m-3", "m-3"},
		{"cookrew://join/abc", ""},
		{"https://example.test/cookrew-machine://m-1", ""},
		{"", ""},
		{"cookrew-machine://", ""},
		{"not a url at all", ""},
	} {
		if got := machineOfURL(c.raw); got != c.id {
			t.Errorf("machineOfURL(%q) = %q, want %q", c.raw, got, c.id)
		}
	}
}

func TestOpenURLGoesIntoTheMachine(t *testing.T) {
	fx := loadFixture(t)
	opened := ""
	s := &Store{Machines: fx.Machines, update: func(func()) {}, OpenMachine: func(id string) { opened = id }}
	if !s.OpenURL("cookrew-machine://m-7/api/m/m-7") {
		t.Fatal("a machine's link was not taken")
	}
	if opened != "m-7" {
		t.Fatalf("opened %q", opened)
	}
	// The account's links stay the daemon's (it knows their shapes).
	opened = ""
	if s.OpenURL("cookrew://join/abc") || opened != "" {
		t.Fatalf("a cookrew:// link was taken by the app: %q", opened)
	}
}

// The bundle declares both schemes: a link of either reaches the app at all.
func TestManifestDeclaresTheSchemes(t *testing.T) {
	raw, err := os.ReadFile("../mygo.json")
	if err != nil {
		t.Skip("mygo.json is not beside the tests")
	}
	for _, scheme := range []string{`"cookrew"`, `"cookrew-machine"`} {
		if !strings.Contains(string(raw), scheme) {
			t.Fatalf("mygo.json lacks %s", scheme)
		}
	}
}
