package framepix

import "encoding/binary"

// Size reads a JPEG's or a PNG's pixel size from its header, without decoding it.
func Size(raw []byte) (w, h int, ok bool) {
	if len(raw) >= 24 && string(raw[:8]) == "\x89PNG\r\n\x1a\n" && string(raw[12:16]) == "IHDR" {
		return int(binary.BigEndian.Uint32(raw[16:])), int(binary.BigEndian.Uint32(raw[20:])), true
	}
	return jpegSize(raw)
}

// jpegSize walks the markers to the first start of frame (as main/jpeg-size.ts).
func jpegSize(raw []byte) (int, int, bool) {
	if len(raw) < 4 || raw[0] != 0xff || raw[1] != 0xd8 {
		return 0, 0, false
	}
	i := 2
	for i+4 <= len(raw) {
		if raw[i] != 0xff {
			return 0, 0, false
		}
		marker := raw[i+1]
		if marker == 0xff { // fill byte
			i++
			continue
		}
		if marker == 0xd8 || marker == 0x01 || (marker >= 0xd0 && marker <= 0xd7) {
			i += 2
			continue
		}
		n := int(binary.BigEndian.Uint16(raw[i+2:]))
		if n < 2 {
			return 0, 0, false
		}
		// SOF0–SOF15, but DHT (c4), JPG (c8) and DAC (cc).
		if marker >= 0xc0 && marker <= 0xcf && marker != 0xc4 && marker != 0xc8 && marker != 0xcc {
			if i+9 > len(raw) {
				return 0, 0, false
			}
			h := int(binary.BigEndian.Uint16(raw[i+5:]))
			w := int(binary.BigEndian.Uint16(raw[i+7:]))
			return w, h, w > 0 && h > 0
		}
		i += 2 + n
	}
	return 0, 0, false
}
