package app

import (
	"context"
	"image"
	"image/draw"
	"os"
	"path/filepath"
	"testing"
)

// P4's references: a roster row's ink avatar and turn block (ref-p4.mjs ·
// board), a browser card's chrome (card) and the sealed slot (slot, setslot).
// The rows are the fixture's own agents, at the phases its activity leaves
// them in.
//
//	go test ./app -run P4Parity -v

// p4Crop lifts a rectangle out of an image onto its own canvas, so two crops
// taken at different origins compare pixel for pixel.
func p4Crop(img image.Image, r image.Rectangle) *image.RGBA {
	out := image.NewRGBA(image.Rect(0, 0, r.Dx(), r.Dy()))
	draw.Draw(out, out.Bounds(), img, r.Min, draw.Src)
	return out
}

// p4Compare compares a crop of the drawing with the same crop of the reference.
func p4Compare(t *testing.T, got image.Image, tag, refName string, refCrop, gotCrop image.Rectangle, mean, off float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", refName))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p4.mjs", refName, err)
	}
	g := p4Crop(got, gotCrop)
	r := p4Crop(ref, refCrop)
	m, o, diff := compare(g, r)
	writePNG(t, filepath.Join(out, refName[:len(refName)-4]+"-"+tag+"-got.png"), got)
	writePNG(t, filepath.Join(out, refName[:len(refName)-4]+"-"+tag+"-diff.png"), diff)
	t.Logf("%-22s got %v ref %v mean |Δ| %.2f / 255, %.1f%% off by >32", refName, gotCrop, refCrop, m, o*100)
	if m > mean || o > off {
		t.Errorf("%s drifted: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%)", refName, m, mean, o*100, off*100)
	}
}

var _ = context.Background
