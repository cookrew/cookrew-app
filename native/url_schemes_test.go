//go:build !js

package main

import (
	"encoding/json"
	"os"
	"slices"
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
