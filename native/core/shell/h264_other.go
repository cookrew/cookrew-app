//go:build !darwin || ios || !cgo

package shell

import "fmt"

// No system H.264 encoder is wired here yet (Windows' Media Foundation one is
// listed in native/REMOTE-H264.md): every viewer keeps JPEG, as the daemon's
// cast-encoder.ts does when `supported` says no.
func h264Supported(string, int, int) bool { return false }

func newH264(string, int, int) (h264Session, error) {
	return nil, fmt.Errorf("this app has no H.264 encoder on this system")
}
