//go:build !js

package app

import (
	"github.com/egoist/mygo/audio"
	_ "github.com/egoist/mygo/audio/aac" // the Mac's voice answers in AAC
	_ "github.com/egoist/mygo/audio/mp4" // …in an MP4 box
)

// decodeSpoken is a spoken reply's audio, decoded in Go. The js build has the
// browser decode it instead (spoken_js.go), so these decoders stay out of the
// console's module.
func decodeSpoken(b []byte) (*audio.Sound, error) { return audio.DecodeSound(b) }
