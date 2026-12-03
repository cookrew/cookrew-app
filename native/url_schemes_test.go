//go:build !js

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// The schemes the app claims are the ones its bundle declares: mygo.json is
// where the graft takes them from (scripts/mygo-graft.cjs · declareSchemes).
func TestURLSchemesAreTheManifests(t *testing.T) {
	data, err := os.ReadFile("mygo.json")
	if err != nil {
		t.Fatal(err)
	}
	var m struct {
		URLSchemes []string `json:"urlSchemes"`
	}
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(m.URLSchemes, urlSchemes) {
		t.Fatalf("mygo.json declares %q, the app claims %q", m.URLSchemes, urlSchemes)
	}
}

func TestOnlyTheAppInUseClaimsTheSchemes(t *testing.T) {
	const app = "/Applications/Cookrew.app"
	for _, c := range []struct {
		name          string
		bundle, box   string
		side, claimed bool
	}{
		{"the app in use", app, "", false, true},
		{"a checkout run (no bundle)", "", "", false, false},
		{"a -sandbox trial of a bundle", app, "/tmp/box", false, false},
		{"the side copy", "/Applications/Cookrew MyGo.app", "", true, false},
		{"a -sandbox trial of the side copy", "/Applications/Cookrew MyGo.app", "/tmp/box", true, false},
	} {
		if got := claimsURLSchemes(c.bundle, c.box, c.side); got != c.claimed {
			t.Errorf("%s: claims %v, want %v", c.name, got, c.claimed)
		}
	}
}

// A second launch's link is heard once. Windows starts the app again with the
// link as its argument, and MyGo hands it to OnOpenURL and the launch to
// OnSecondInstance, both: where OnOpenURL listens, main hears the launch
// without the link (else index.ts · 'second-instance' would act on it again).
func TestASecondLaunchsLinkIsHeardOnce(t *testing.T) {
	exe := `C:\Program Files\Cookrew\Cookrew.exe`
	args := []string{exe, "--flag", "cookrew://pair?code=中文", "COOKREW-MACHINE://m1/api", "cookrewish://x", "C:\\file.txt"}
	if got := secondInstanceArgs(args, true); !slices.Equal(got, []string{exe, "--flag", "cookrewish://x", "C:\\file.txt"}) {
		t.Fatalf("installed: main hears %q", got)
	}
	// A checkout's run has no OnOpenURL: main reads the link out of the launch, as Electron's did.
	if got := secondInstanceArgs(args, false); !slices.Equal(got, args) {
		t.Fatalf("checkout: main hears %q", got)
	}
	if got := launchLink([]string{"-sandbox", "/tmp/x", "cookrew://a", "cookrew://b"}); got != "cookrew://a" {
		t.Fatalf("launch link %q", got)
	}
	if got := launchLink([]string{"cookrew-machine://m1"}); got != "" {
		t.Fatalf("a machine link is not main's: %q", got)
	}
}

// ONE listener for a second launch. There were two (oneInstance and attachDesk,
// the same body), so every second launch reached main twice — on Windows that is
// every click on the app's icon while it runs, and every link.
func TestOneListenerForASecondLaunch(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	call := regexp.MustCompile(`\bmygo\.App\.OnSecondInstance\(`)
	var at []string
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for range call.FindAllIndex(src, -1) {
			at = append(at, f)
		}
	}
	if len(at) != 1 {
		t.Fatalf("mygo.App.OnSecondInstance is called %d times (%q): main hears each second launch that often", len(at), at)
	}
}
