package app

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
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

// POI's fills are quiet, and decided in one place (skin_poi.go · quietFills): a count, a seal
// and a thing's tint are their colour washed into the card, never a slab of it.
func TestPOIFillsAreQuiet(t *testing.T) {
	for _, night := range []bool{false, true} {
		k := InkOf("poi", night)
		for name, fill := range map[string]ui.Color{"seal": k.SealFill, "wait": k.WaitFill, "tint": k.tintFill("rr-browser")} {
			if d := contrastOf(fill, k.Card); d > 1.6 {
				t.Errorf("night=%v: the %s fill stands out from the card at %.2f:1; keep it a wash", night, name, d)
			}
		}
		if contrastOf(k.OnWait, k.WaitFill) < 4.5 || contrastOf(k.OnSeal, k.SealFill) < 4.5 || contrastOf(k.onTint("rr-browser"), k.tintFill("rr-browser")) < 4.5 {
			t.Errorf("night=%v: words on a quiet fill must stay readable", night)
		}
	}
	if k := InkOf("ink", false); k.WaitFill != k.Wait || k.tintFill("x") != tintOf("x") {
		t.Error("other skins keep their fills")
	}
	files, _ := filepath.Glob("*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || f == "skin_poi.go" {
			continue
		}
		b, _ := os.ReadFile(f)
		for _, line := range strings.Split(string(b), "\n") {
			code := strings.TrimSpace(line)
			if strings.Contains(code, "tintOf(") && !strings.HasPrefix(code, "//") && !strings.HasPrefix(code, "func tintOf(") {
				t.Errorf("%s fills with tintOf; use k.tintFill so the skin decides: %s", f, code)
			}
		}
	}
}

// One state light under POI (owner 12-07): the avatar's corner LED and the pager's square are
// the same colour and turn the same way, working in the accent.
func TestPOIStateLightIsOne(t *testing.T) {
	k := InkOf("poi", false)
	col, turn, op := k.poiLight("working", 900)
	if col != k.Gold || op != 1 {
		t.Fatalf("a working light is the accent, fully lit: %v %v", col, op)
	}
	if pt, _ := pipMotion("working", false, false, 900); turn != pt || turn == 0 {
		t.Fatalf("the avatar's light must turn with the pager's square: %v vs %v", turn, pt)
	}
	if _, _, op := k.poiLight("waiting", 600); op >= 1 {
		t.Fatal("a waiting light blinks")
	}
	if col, turn, _ := k.poiLight("monitoring", 900); col != k.Watch || turn != 0 {
		t.Fatal("a monitoring light is the watch's colour, still")
	}
}
