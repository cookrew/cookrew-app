//go:build !darwin || !cgo

package h264dec

import "errors"

// Available says whether this system decodes the live view: not here yet
// (Windows' Media Foundation, Android's MediaCodec and the browser build's
// WebCodecs are listed in native/REMOTE-H264.md), so the view keeps JPEG.
func Available() bool { return false }

// New is never asked where Available says no.
func New() (Decoder, error) { return nil, errors.New("h264dec: no H.264 decoder on this system") }
