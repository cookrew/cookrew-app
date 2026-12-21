//go:build !js

package main

import (
	"encoding/binary"
	"testing"
)

// A TrueColor X screen's pixels as XGetImage gives them (32 bits, BGRX in memory
// on a little-endian server), each channel back at eight bits, rows padded.
func TestX11PixelsRGBA(t *testing.T) {
	const stride = 12 // two pixels and four bytes of padding
	data := make([]byte, stride*2)
	binary.LittleEndian.PutUint32(data[0:], 0x00ff8000)  // orange
	binary.LittleEndian.PutUint32(data[4:], 0x000000ff)  // blue
	binary.LittleEndian.PutUint32(data[12:], 0x0000ff00) // green
	binary.LittleEndian.PutUint32(data[16:], 0x00ffffff) // white
	img, err := x11Pixels{data: data, width: 2, height: 2, stride: stride, bitsPerPixel: 32,
		redMask: 0xff0000, greenMask: 0x00ff00, blueMask: 0x0000ff}.rgba()
	if err != nil {
		t.Fatal(err)
	}
	want := [][4]uint8{{0xff, 0x80, 0, 0xff}, {0, 0, 0xff, 0xff}, {0, 0xff, 0, 0xff}, {0xff, 0xff, 0xff, 0xff}}
	for i, w := range want {
		x, y := i%2, i/2
		got := img.RGBAAt(x, y)
		if [4]uint8{got.R, got.G, got.B, got.A} != w {
			t.Fatalf("pixel %d,%d = %v, want %v", x, y, got, w)
		}
	}
}

func TestX11PixelsBigEndianAndRefusals(t *testing.T) {
	data := make([]byte, 4)
	binary.BigEndian.PutUint32(data, 0x00102030)
	img, err := x11Pixels{data: data, width: 1, height: 1, stride: 4, bitsPerPixel: 32, msbFirst: true,
		redMask: 0xff0000, greenMask: 0x00ff00, blueMask: 0x0000ff}.rgba()
	if err != nil {
		t.Fatal(err)
	}
	if c := img.RGBAAt(0, 0); c.R != 0x10 || c.G != 0x20 || c.B != 0x30 {
		t.Fatalf("big-endian pixel read as %v", c)
	}
	if _, err := (x11Pixels{data: make([]byte, 2), width: 1, height: 1, stride: 2, bitsPerPixel: 16}).rgba(); err == nil {
		t.Fatal("a 16-bit screen was read")
	}
	if _, err := (x11Pixels{data: make([]byte, 4), width: 2, height: 1, stride: 8, bitsPerPixel: 32}).rgba(); err == nil {
		t.Fatal("a short picture was read past its end")
	}
}

// An area is cut to the root window: outside it XGetImage is an X error, which ends the app.
func TestX11AreaStaysOnTheScreen(t *testing.T) {
	x, y, w, h, ok := x11Area(-10, 20, 1000, 2000, 1920, 1080)
	if !ok || x != 0 || y != 20 || w != 990 || h != 1060 {
		t.Fatalf("got %d,%d %dx%d %v", x, y, w, h, ok)
	}
	if _, _, _, _, ok := x11Area(1920, 0, 100, 100, 1920, 1080); ok {
		t.Fatal("an area right of the screen was asked for")
	}
	if _, _, _, _, ok := x11Area(5, 5, 0.5, 10, 1920, 1080); ok {
		t.Fatal("an area under a pixel wide was asked for")
	}
}
