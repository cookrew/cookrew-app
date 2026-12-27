//go:build darwin && !ios && cgo

package shell

/*
#cgo LDFLAGS: -framework ImageIO -framework CoreGraphics -framework CoreFoundation -framework Accelerate
#include <ImageIO/ImageIO.h>
#include <CoreGraphics/CoreGraphics.h>
#include <CoreFoundation/CoreFoundation.h>
#include <Accelerate/Accelerate.h>
#include <stdlib.h>
#include <string.h>

// fit_frame is a frame's whole fit on the system's own code: ImageIO decodes
// (JPEG or PNG), the crop is a view into those pixels (no copy), vImage
// resamples it to exactly w x h, ImageIO encodes JPEG at quality.
// 0 and *out (free()d by the caller) on success.
//
// Measured on a 3456x2234 Retina frame fitted to 1920 (image_bench_test.go):
// decode ~20 ms, vImage ~11 ms, encode ~7 ms. CGContextDrawImage's resample
// was ~30 ms of it, and Go's own codecs ~170 ms all told.
static int fit_frame(const void *src, size_t n, int cx, int cy, int cw, int ch,
                     int w, int h, double quality, void **out, size_t *out_n) {
	int rc = 1;
	CFDataRef data = CFDataCreateWithBytesNoCopy(NULL, src, (CFIndex)n, kCFAllocatorNull);
	CGImageSourceRef source = NULL;
	CGImageRef img = NULL, fitted = NULL;
	CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
	vImage_Buffer pixels = {0}, scaled = {0};
	CFMutableDataRef jpeg = NULL;
	CGImageDestinationRef dest = NULL;
	vImage_CGImageFormat format = {
		.bitsPerComponent = 8, .bitsPerPixel = 32, .colorSpace = space,
		.bitmapInfo = kCGImageAlphaNoneSkipLast | kCGBitmapByteOrder32Big,
		.renderingIntent = kCGRenderingIntentDefault,
	};
	if (!data || !space) goto done;
	source = CGImageSourceCreateWithData(data, NULL);
	if (!source || CGImageSourceGetCount(source) < 1) goto done;
	img = CGImageSourceCreateImageAtIndex(source, 0, NULL);
	if (!img) goto done;
	// A JPEG has no transparency: what shows through is white, not the black of no ground.
	const CGFloat white[] = {1, 1, 1};
	if (vImageBuffer_InitWithCGImage(&pixels, &format, white, img, kvImageNoFlags) != kvImageNoError) goto done;
	if (cx < 0 || cy < 0 || cw < 1 || ch < 1 || (vImagePixelCount)(cx + cw) > pixels.width || (vImagePixelCount)(cy + ch) > pixels.height) goto done;
	vImage_Buffer area = {
		.data = (uint8_t *)pixels.data + (size_t)cy * pixels.rowBytes + (size_t)cx * 4,
		.height = (vImagePixelCount)ch, .width = (vImagePixelCount)cw, .rowBytes = pixels.rowBytes,
	};
	vImage_Buffer *final = &area;
	if (cw != w || ch != h) {
		if (vImageBuffer_Init(&scaled, (vImagePixelCount)h, (vImagePixelCount)w, 32, kvImageNoFlags) != kvImageNoError) goto done;
		if (vImageScale_ARGB8888(&area, &scaled, NULL, kvImageNoFlags) != kvImageNoError) goto done;
		final = &scaled;
	}
	{
		vImage_Error err = kvImageNoError;
		fitted = vImageCreateCGImageFromBuffer(final, &format, NULL, NULL, kvImageNoFlags, &err);
		if (!fitted || err != kvImageNoError) goto done;
	}
	jpeg = CFDataCreateMutable(NULL, 0);
	dest = CGImageDestinationCreateWithData(jpeg, CFSTR("public.jpeg"), 1, NULL);
	if (!dest) goto done;
	{
		CFNumberRef q = CFNumberCreate(NULL, kCFNumberDoubleType, &quality);
		const void *keys[] = { kCGImageDestinationLossyCompressionQuality };
		const void *values[] = { q };
		CFDictionaryRef props = CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
		CGImageDestinationAddImage(dest, fitted, props);
		CFRelease(props);
		CFRelease(q);
	}
	if (!CGImageDestinationFinalize(dest)) goto done;
	*out_n = (size_t)CFDataGetLength(jpeg);
	*out = malloc(*out_n);
	if (!*out) goto done;
	memcpy(*out, CFDataGetBytePtr(jpeg), *out_n);
	rc = 0;
done:
	if (dest) CFRelease(dest);
	if (jpeg) CFRelease(jpeg);
	if (fitted) CGImageRelease(fitted);
	free(scaled.data);
	free(pixels.data);
	if (img) CGImageRelease(img);
	if (source) CFRelease(source);
	if (data) CFRelease(data);
	if (space) CGColorSpaceRelease(space);
	return rc;
}

// image_size reads a picture's pixel size from its header, decoding nothing.
static int image_size(const void *src, size_t n, int *w, int *h) {
	int rc = 1;
	CFDataRef data = CFDataCreateWithBytesNoCopy(NULL, src, (CFIndex)n, kCFAllocatorNull);
	CGImageSourceRef source = data ? CGImageSourceCreateWithData(data, NULL) : NULL;
	CFDictionaryRef props = source && CGImageSourceGetCount(source) > 0 ? CGImageSourceCopyPropertiesAtIndex(source, 0, NULL) : NULL;
	if (props) {
		CFNumberRef pw = CFDictionaryGetValue(props, kCGImagePropertyPixelWidth);
		CFNumberRef ph = CFDictionaryGetValue(props, kCGImagePropertyPixelHeight);
		if (pw && ph && CFNumberGetValue(pw, kCFNumberIntType, w) && CFNumberGetValue(ph, kCFNumberIntType, h) && *w > 0 && *h > 0) rc = 0;
		CFRelease(props);
	}
	if (source) CFRelease(source);
	if (data) CFRelease(data);
	return rc;
}
*/
import "C"

import (
	"image"
	"unsafe"
)

// systemFit is fitJPEG on the Mac's own decoder, resampler and encoder:
// about a quarter of the pure-Go codecs' time on a Retina frame
// (image_bench_test.go). ok is false when the system cannot read the picture
// or its header lies about its size; the caller then fits it in Go, and says
// why if that fails too. Neither path applies an orientation tag
// (CGImageSourceCreateImageAtIndex hands the stored pixels, as Go's decoder
// does), so a frame is the same picture whichever fitted it.
func systemFit(src []byte, f Fit) (out []byte, w, h int, ok bool) {
	if len(src) == 0 {
		return nil, 0, 0, false
	}
	p := C.CBytes(src)
	defer C.free(p)
	var sw, sh C.int
	if C.image_size(p, C.size_t(len(src)), &sw, &sh) != 0 {
		return nil, 0, 0, false
	}
	area, w, h, err := fitArea(image.Rect(0, 0, int(sw), int(sh)), f)
	if err != nil {
		return nil, 0, 0, false
	}
	var jpg unsafe.Pointer
	var n C.size_t
	q := float64(fitQuality(f.Quality)) / 100
	if C.fit_frame(p, C.size_t(len(src)), C.int(area.Min.X), C.int(area.Min.Y), C.int(area.Dx()), C.int(area.Dy()),
		C.int(w), C.int(h), C.double(q), &jpg, &n) != 0 {
		return nil, 0, 0, false
	}
	defer C.free(jpg)
	return C.GoBytes(jpg, C.int(n)), w, h, true
}
