//go:build darwin && cgo

package framepix

/*
#cgo LDFLAGS: -framework ImageIO -framework CoreGraphics -framework CoreFoundation
#include <ImageIO/ImageIO.h>
#include <CoreGraphics/CoreGraphics.h>

// fp_decode draws the picture into pix (w*h*4, RGBA, opaque) in the picture's
// own colour space, so no colour is converted: the pixels are the frame's, as
// Go's decoder gave them. 0 on success. The fourth byte is CoreGraphics' skipped
// one, which it writes 255 (TestDecodeIsTheFrameAndOpaque holds it to that):
// twice as fast as asking for premultiplied alpha (8.4 ms against 16.5 for 2x).
static int fp_decode(const void *data, long n, void *pix, int w, int h) {
	CFDataRef d = CFDataCreateWithBytesNoCopy(NULL, data, n, kCFAllocatorNull);
	if (!d) return 1;
	CGImageSourceRef src = CGImageSourceCreateWithData(d, NULL);
	CFRelease(d);
	if (!src) return 2;
	CGImageRef img = CGImageSourceCreateImageAtIndex(src, 0, NULL);
	CFRelease(src);
	if (!img) return 3;
	if ((int)CGImageGetWidth(img) != w || (int)CGImageGetHeight(img) != h) {
		CGImageRelease(img);
		return 4;
	}
	CGColorSpaceRef cs = CGImageGetColorSpace(img);
	CGColorSpaceRef own = NULL;
	if (!cs || CGColorSpaceGetModel(cs) != kCGColorSpaceModelRGB) {
		own = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
		cs = own;
	}
	CGContextRef ctx = CGBitmapContextCreate(pix, w, h, 8, (size_t)w * 4, cs, kCGImageAlphaNoneSkipLast);
	if (own) CGColorSpaceRelease(own);
	if (!ctx) {
		CGImageRelease(img);
		return 5;
	}
	CGContextSetBlendMode(ctx, kCGBlendModeCopy);
	CGContextSetInterpolationQuality(ctx, kCGInterpolationNone);
	CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), img);
	CGContextRelease(ctx);
	CGImageRelease(img);
	return 0;
}
*/
import "C"

import (
	"fmt"
	"unsafe"
)

// decodeInto is ImageIO's decoder (AppleJPEG), drawn straight into buf.
func decodeInto(raw []byte, buf []byte, w, h int) error {
	if len(raw) == 0 || len(buf) < w*h*4 {
		return fmt.Errorf("framepix: nothing to decode")
	}
	if rc := C.fp_decode(unsafe.Pointer(&raw[0]), C.long(len(raw)), unsafe.Pointer(&buf[0]), C.int(w), C.int(h)); rc != 0 {
		return fmt.Errorf("framepix: ImageIO could not decode the frame (%d)", int(rc))
	}
	return nil
}
