// Package upright turns a photo the way it is to be looked at.
//
// A camera writes its pixels as the sensor lies and says in the JPEG's EXIF how
// far to turn them. image/jpeg does not read that number, and an encoder writes
// pixels only: a photo that is decoded and encoded again reaches its reader on
// its side, while the file it came from looks right in every viewer.
package upright

import (
	"encoding/binary"
	"image"
)

// Orientation is the EXIF orientation of a JPEG, 1 to 8; 1 (as stored) for a
// picture that names none, is no JPEG, or cannot be read.
func Orientation(jpg []byte) int {
	if len(jpg) < 4 || jpg[0] != 0xFF || jpg[1] != 0xD8 {
		return 1
	}
	for i := 2; i+4 <= len(jpg); {
		if jpg[i] != 0xFF {
			return 1
		}
		marker := jpg[i+1]
		switch {
		case marker == 0xFF: // a fill byte before a marker
			i++
			continue
		case marker == 0xDA || marker == 0xD9: // the picture itself begins, or the file ends
			return 1
		case marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7): // markers without a length
			i += 2
			continue
		}
		size := int(binary.BigEndian.Uint16(jpg[i+2:]))
		if size < 2 || i+2+size > len(jpg) {
			return 1
		}
		segment := jpg[i+4 : i+2+size]
		if marker == 0xE1 && len(segment) >= 6 && string(segment[:6]) == "Exif\x00\x00" {
			return tiffOrientation(segment[6:])
		}
		i += 2 + size
	}
	return 1
}

// tiffOrientation reads tag 0x0112 of the first directory of an EXIF block.
func tiffOrientation(tiff []byte) int {
	if len(tiff) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(tiff[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 1
	}
	if order.Uint16(tiff[2:]) != 42 {
		return 1
	}
	at := int(order.Uint32(tiff[4:]))
	if at < 8 || at+2 > len(tiff) {
		return 1
	}
	entries := int(order.Uint16(tiff[at:]))
	for e := 0; e < entries; e++ {
		entry := at + 2 + 12*e
		if entry+12 > len(tiff) {
			return 1
		}
		if order.Uint16(tiff[entry:]) != 0x0112 {
			continue
		}
		if o := int(order.Uint16(tiff[entry+8:])); order.Uint16(tiff[entry+2:]) == 3 && o >= 1 && o <= 8 {
			return o
		}
		return 1
	}
	return 1
}

// Turn answers src as orientation o says it is to be looked at: a new picture,
// its sides swapped for 5 to 8. For 1, and for a number that is no orientation,
// it answers src itself.
func Turn(src *image.RGBA, o int) *image.RGBA {
	if o < 2 || o > 8 {
		return src
	}
	w, h := src.Rect.Dx(), src.Rect.Dy()
	dw, dh := w, h
	if o >= 5 {
		dw, dh = h, w
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < dh; y++ {
		for x := 0; x < dw; x++ {
			sx, sy := x, y
			switch o {
			case 2:
				sx = w - 1 - x
			case 3:
				sx, sy = w-1-x, h-1-y
			case 4:
				sy = h - 1 - y
			case 5:
				sx, sy = y, x
			case 6:
				sx, sy = y, h-1-x
			case 7:
				sx, sy = w-1-y, h-1-x
			case 8:
				sx, sy = w-1-y, x
			}
			from := sy*src.Stride + sx*4
			to := y*dst.Stride + x*4
			copy(dst.Pix[to:to+4], src.Pix[from:from+4])
		}
	}
	return dst
}
