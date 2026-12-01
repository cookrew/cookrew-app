package app

import "github.com/cookrew/cookrew-app/native/app/zoom"

// A phone reads the workspaces stop as a page (zoom-camera.ts · deviceCam,
// narrow): the grid fills the width 16 in from each side and starts under the
// title and the per-row pill, whatever the count.
const (
	p6PhoneHead = 56 // PHONE_HEAD
	p6PhoneSide = 16 // PHONE_SIDE
)

// p6PhoneDeviceCam is deviceCam on a phone, at rest (no pan).
func p6PhoneDeviceCam(d zoom.Device, w, h float64) cam {
	S := min(d.Face, (w-p6PhoneSide*2)/d.Box.W)
	return cam{S, w / 2, p6PhoneHead - d.GridTop*S}
}
