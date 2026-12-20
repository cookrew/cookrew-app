// Package h264dec decodes a card's live view as the Mac sends it
// (src/shared/cast-video.ts): Annex B access units, one per call, a key frame
// carrying its own SPS and PPS. The console decodes them with WebCodecs
// (renderer cast-video-decoder.ts); the native app with the system's own
// decoder (VideoToolbox on a Mac and an iPhone, h264dec_darwin.go; MediaCodec
// on Android, h264dec_android.go). Where there is none, Available says so and
// the view keeps JPEG.
package h264dec

import (
	"errors"
	"image"
)

// ErrNoParameterSets is a stream that starts without a key frame's SPS and PPS.
var ErrNoParameterSets = errors.New("h264dec: no SPS/PPS before the first picture")

// Decoder is one line's decoder. Not safe for concurrent use.
type Decoder interface {
	// Decode one access unit. nil, nil: it made no picture (parameter sets alone).
	Decode(au []byte) (*image.RGBA, error)
	Close()
}

// NALs splits an Annex B access unit into its NAL units (start codes removed).
func NALs(au []byte) [][]byte {
	var out [][]byte
	start := -1
	i := 0
	for i+2 < len(au) {
		if au[i] == 0 && au[i+1] == 0 && (au[i+2] == 1 || (i+3 < len(au) && au[i+2] == 0 && au[i+3] == 1)) {
			code := 3
			if au[i+2] == 0 {
				code = 4
			}
			if start >= 0 {
				out = append(out, trimZeros(au[start:i]))
			}
			start = i + code
			i += code
			continue
		}
		i++
	}
	if start >= 0 && start < len(au) {
		out = append(out, au[start:])
	}
	return out
}

func trimZeros(b []byte) []byte {
	for len(b) > 0 && b[len(b)-1] == 0 {
		b = b[:len(b)-1]
	}
	return b
}
