package shell

import "github.com/cookrew/cookrew-app/native/core/desk"

// DeskFrames is Frames on a machine whose screen is the app's own to picture
// (Windows, core/desk): each display's frame, matched to its monitor by id,
// fitted to maxSide; a display with no picture keeps its place with none. The
// app's Frames is this (native/shell_capture_windows.go), and so is the one
// of the tests that stand in for the app (core/daemon's phone e2e).
func DeskFrames(displays []Display, maxSide int) ([]Frame, error) {
	ids := make([]string, len(displays))
	for i, d := range displays {
		ids[i] = d.ID
	}
	pics, err := desk.Pictures(ids, maxSide)
	if err != nil {
		return nil, err
	}
	out := make([]Frame, len(pics))
	for i, p := range pics {
		out[i] = Frame{DisplayID: p.Display}
		if len(p.JPEG) > 0 {
			out[i].JPEG, out[i].Width, out[i].Height = p.JPEG, float64(p.W), float64(p.H)
		}
	}
	return out, nil
}
