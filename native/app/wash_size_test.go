package app

import "testing"

// A capped wash keeps its proportions and its fades' share of each side, so
// stretched back over the box it draws the same soft edge.
func TestWashPixelsKeepTheFade(t *testing.T) {
	w, h, fx, fy := washPixels(3000, 40000, 213, 5549)
	if w > washMax || h > washMax || w < 1 || h < 1 {
		t.Fatalf("%d × %d", w, h)
	}
	if got, want := fy/float32(h), float32(5549)/40000; got < want*0.98 || got > want*1.02 {
		t.Fatalf("fy share %v, want %v", got, want)
	}
	if got, want := fx/float32(w), float32(213)/3000; got < want*0.95 || got > want*1.05 {
		t.Fatalf("fx share %v, want %v", got, want)
	}
	if w, h, fx, fy := washPixels(1200, 800, 85, 111); w != 1200 || h != 800 || fx != 85 || fy != 111 {
		t.Fatalf("a small wash changed: %d × %d, %v %v", w, h, fx, fy)
	}
}
