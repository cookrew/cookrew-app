//go:build !js

package main

import (
	"encoding/binary"
	"fmt"
	"image"
	"math/bits"
)

// X11's screen picture (an XImage in ZPixmap form) as the cast takes it, and the
// area that may be asked of the root window. Pure, so they are tested anywhere;
// shell_capture_linux.go is what reads the screen.

// x11Pixels is one XImage's rows: what XGetImage handed back, read as it says it is laid out.
type x11Pixels struct {
	data                         []byte
	width, height, stride        int
	bitsPerPixel                 int
	msbFirst                     bool
	redMask, greenMask, blueMask uint64
}

// rgba is the picture with each channel moved to eight bits. Only whole 32-bit
// pixels: what every TrueColor X server of the last twenty years gives a 24-bit root.
func (p x11Pixels) rgba() (*image.RGBA, error) {
	if p.bitsPerPixel != 32 {
		return nil, fmt.Errorf("the X screen has %d bits a pixel, and only 32 are read", p.bitsPerPixel)
	}
	if p.width < 1 || p.height < 1 || p.stride < p.width*4 || len(p.data) < p.stride*(p.height-1)+p.width*4 {
		return nil, fmt.Errorf("the X screen's picture is not whole")
	}
	red, green, blue := channelOf(p.redMask), channelOf(p.greenMask), channelOf(p.blueMask)
	out := image.NewRGBA(image.Rect(0, 0, p.width, p.height))
	for y := 0; y < p.height; y++ {
		row := p.data[y*p.stride:]
		dst := out.Pix[y*out.Stride:]
		for x := 0; x < p.width; x++ {
			var px uint32
			if p.msbFirst {
				px = binary.BigEndian.Uint32(row[x*4:])
			} else {
				px = binary.LittleEndian.Uint32(row[x*4:])
			}
			dst[x*4] = red.of(px)
			dst[x*4+1] = green.of(px)
			dst[x*4+2] = blue.of(px)
			dst[x*4+3] = 0xff
		}
	}
	return out, nil
}

// channel is one colour's place in a pixel: its mask, how far it is shifted, how many bits wide.
type channel struct {
	mask  uint32
	shift int
	width int
}

func channelOf(mask uint64) channel {
	m := uint32(mask)
	if m == 0 {
		return channel{}
	}
	return channel{mask: m, shift: bits.TrailingZeros32(m), width: bits.OnesCount32(m)}
}

func (c channel) of(px uint32) uint8 {
	if c.width == 0 {
		return 0
	}
	v := (px & c.mask) >> c.shift
	if c.width == 8 {
		return uint8(v)
	}
	return uint8(v * 255 / (1<<c.width - 1))
}

// x11Area is the part of an asked area (in X pixels) that lies on the root
// window: XGetImage outside it is an X error, and Xlib's default handler ends
// the process. ok false when nothing of it is on the screen.
func x11Area(x, y, w, h float64, screenW, screenH int) (ax, ay, aw, ah int, ok bool) {
	left, top := max(int(x), 0), max(int(y), 0)
	right, bottom := min(int(x+w), screenW), min(int(y+h), screenH)
	if right-left < 1 || bottom-top < 1 {
		return 0, 0, 0, 0, false
	}
	return left, top, right - left, bottom - top, true
}
