package app

import (
	"image"
	"os"
	"testing"
)

// TestP6PhoneParity is the navigator on a phone (zoom/ZoomView.tsx narrow,
// MobileBrowserFrame.tsx), against parity/ref/p6-phone-*.png, shot at 390×844
// by native/parity/ref-p6.mjs.
//
// The phone's navigator is not drawn yet: its camera and its words
// (zoom-camera.ts · phoneCamera/phoneThumbs, scene-words.ts), its bar and its
// header (zoom.css · @media (max-width: 700px)), and the stops still ask for
// the desk's layout (`narrow: false` throughout app/stop_*.go). The references
// and these scenes are here so the work picks up where it stopped:
//
//	P6_PHONE=1 go test ./app -run P6PhoneParity -v
//
// The frame in full on a phone (phone-frame) rides on that layout: its surface
// is drawn (cast.go) but the card it stands in is the desk's.
func TestP6PhoneParity(t *testing.T) {
	if os.Getenv("P6_PHONE") == "" {
		t.Skip("the phone layout is not ported yet; P6_PHONE=1 to see where it stands")
	}
	phone := image.Rect(0, 0, 390, 844)
	t.Run("phone-devices", func(t *testing.T) {
		s, settle := p6Store(t, StopDevices)
		p6Draw(t, s, settle, "phone-devices", 390, 844, phone, 4.5, 0.06)
	})
	t.Run("phone-workspaces", func(t *testing.T) {
		s, settle := p6Store(t, StopWorkspaces)
		p6Draw(t, s, settle, "phone-workspaces", 390, 844, phone, 4.5, 0.06)
	})
	t.Run("phone-crew", func(t *testing.T) {
		s, settle := p6Store(t, StopAgents)
		p6Draw(t, s, settle, "phone-crew", 390, 844, phone, 4.5, 0.06)
	})
	t.Run("phone-items", func(t *testing.T) {
		s, settle := p6Store(t, StopArtifacts)
		p6Draw(t, s, settle, "phone-items", 390, 844, phone, 4.5, 0.06)
	})
	// MobileBrowserFrame on a phone: the page in full, the frame on its unavailable surface.
	t.Run("phone-frame", func(t *testing.T) {
		s, settle := p6Store(t, StopArtifacts)
		s.noCast = true
		s.closeCast()
		s.openItem("rr-browser")
		p6Draw(t, s, settle, "phone-frame", 390, 844, phone, 4.5, 0.06)
	})
	// Every machine on a phone, under the header and over the bar: the layout, the
	// held words and the gauges' stretched rows are in; the frames' 0.6 px lines are not.
	t.Run("phone-devices-scene", func(t *testing.T) {
		s, settle := p6Store(t, StopDevices)
		p6DrawAs(t, s, settle, "phone-devices", "phone-devices-scene", 390, 844, image.Rect(0, 55, 390, 780), 4.5, 0.06)
	})
}
