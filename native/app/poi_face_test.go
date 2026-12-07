package app

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// A skin's face is decided in one place (owner 12-07: "改一处全部生效"): View sets the frame's
// face look, FaceOf reads it. Under POI every face hides its disc and keeps its colours.
func TestPOIFacesHaveOneLook(t *testing.T) {
	defer setFaceLook(InkOf("ink", false))
	setFaceLook(InkOf("poi", false))
	f := FaceOf("a1", "claude", "working", false, "large")
	if !f.Toned || !strings.Contains(f.Markup, `opacity="0"`) {
		t.Fatal("a POI face must hide its disc")
	}
	if !strings.Contains(strings.ToLower(f.Markup), "#d97757") && !strings.Contains(f.Markup, "rgb(217, 119, 87)") {
		t.Fatal("a POI face must keep its own colours")
	}
	setFaceLook(InkOf("ink", false))
	if FaceOf("a1", "claude", "working", false, "large").Toned {
		t.Fatal("other skins keep the round face")
	}
}

// No call site picks a face's look for itself: FaceOfToned is look.go's alone, and no view
// draws POI's card around a face by hand.
func TestNoCallSiteChoosesTheFaceLook(t *testing.T) {
	files, _ := filepath.Glob("*.go")
	byHand := regexp.MustCompile(`FaceOfToned\(|machineFace\(|screenBox\(`)
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || f == "look.go" {
			continue
		}
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if m := byHand.Find(raw); m != nil {
			t.Errorf("%s chooses a face's look itself (%s); let faceLook decide (skin_poi.go)", f, m)
		}
	}
}
