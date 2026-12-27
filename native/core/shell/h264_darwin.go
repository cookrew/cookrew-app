//go:build darwin && !ios && cgo

package shell

/*
#cgo LDFLAGS: -framework VideoToolbox -framework CoreMedia -framework CoreVideo -framework ImageIO -framework CoreGraphics -framework CoreFoundation -framework Accelerate -framework IOSurface
#include <VideoToolbox/VideoToolbox.h>
#include <CoreMedia/CoreMedia.h>
#include <CoreVideo/CoreVideo.h>
#include <ImageIO/ImageIO.h>
#include <Accelerate/Accelerate.h>
#include <IOSurface/IOSurface.h>
#include <CoreGraphics/CoreGraphics.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

// One viewer's encoder: a VTCompressionSession over a BGRX canvas the
// pictures are drawn into (src/shared/cast-encoder-script.ts does the same on
// an OffscreenCanvas). Every encode is completed before it returns, so each
// call gives back its own access unit, in Annex B.
typedef struct {
	VTCompressionSessionRef vt;
	int w, h, profile, bitrate, fps, hardware, mode;
	// The last encode's stages, ms: decode, draw, copy, encode.
	double ms[4];
	CGContextRef ctx;
	uint8_t *pixels, *last;
	int haveLast;
	uint8_t *out;
	size_t outLen, outCap;
	int outKey, outStatus;
	VTPixelTransferSessionRef scaler; // for a stream's picture of another size (cenc_encode_held)
} cenc;

static CFStringRef profile_level(int profile) {
	switch (profile) {
	case 0: return kVTProfileLevel_H264_Baseline_AutoLevel;
	case 2: return kVTProfileLevel_H264_High_AutoLevel;
	default: return kVTProfileLevel_H264_Main_AutoLevel;
	}
}

static int grow(cenc *e, size_t more) {
	if (e->outLen + more <= e->outCap) return 1;
	size_t cap = e->outCap ? e->outCap : 65536;
	while (cap < e->outLen + more) cap *= 2;
	uint8_t *p = realloc(e->out, cap);
	if (!p) return 0;
	e->out = p;
	e->outCap = cap;
	return 1;
}

static const uint8_t start_code[4] = {0, 0, 0, 1};

static void append_nal(cenc *e, const uint8_t *nal, size_t n) {
	if (!grow(e, n + 4)) { e->outStatus = -1; return; }
	memcpy(e->out + e->outLen, start_code, 4);
	memcpy(e->out + e->outLen + 4, nal, n);
	e->outLen += n + 4;
}

// AVCC (length-prefixed) in, Annex B out; a key frame's SPS and PPS first.
static void on_encoded(void *ref, void *frameRef, OSStatus status, VTEncodeInfoFlags flags, CMSampleBufferRef sample) {
	cenc *e = (cenc *)ref;
	if (status != noErr) { e->outStatus = (int)status; return; }
	if (!sample || (flags & kVTEncodeInfo_FrameDropped)) return;
	int key = 1;
	CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sample, false);
	if (attachments && CFArrayGetCount(attachments) > 0) {
		CFDictionaryRef a = CFArrayGetValueAtIndex(attachments, 0);
		CFBooleanRef notSync = NULL;
		if (CFDictionaryGetValueIfPresent(a, kCMSampleAttachmentKey_NotSync, (const void **)&notSync) && notSync == kCFBooleanTrue) key = 0;
	}
	CMFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sample);
	int lengthSize = 4;
	size_t sets = 0;
	if (format) {
		CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 0, NULL, NULL, &sets, &lengthSize);
		if (key) {
			for (size_t i = 0; i < sets; i++) {
				const uint8_t *ps = NULL;
				size_t psn = 0;
				if (CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, i, &ps, &psn, NULL, NULL) == noErr) append_nal(e, ps, psn);
			}
		}
	}
	CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
	if (!block) return;
	size_t total = CMBlockBufferGetDataLength(block);
	uint8_t *data = malloc(total);
	if (!data) { e->outStatus = -1; return; }
	if (CMBlockBufferCopyDataBytes(block, 0, total, data) != kCMBlockBufferNoErr) { free(data); e->outStatus = -1; return; }
	size_t at = 0;
	while (at + (size_t)lengthSize <= total) {
		size_t n = 0;
		for (int i = 0; i < lengthSize; i++) n = (n << 8) | data[at + i];
		at += (size_t)lengthSize;
		if (n > total - at) break;
		append_nal(e, data + at, n);
		at += n;
	}
	free(data);
	if (e->outLen > 0 && key) e->outKey = 1;
}

static void set_num(VTCompressionSessionRef vt, CFStringRef key, int v) {
	CFNumberRef n = CFNumberCreate(NULL, kCFNumberIntType, &v);
	VTSessionSetProperty(vt, key, n);
	CFRelease(n);
}

static void apply_rate(cenc *e) {
	if (!e->vt) return;
	if (e->bitrate > 0) {
		set_num(e->vt, kVTCompressionPropertyKey_AverageBitRate, e->bitrate);
		// A one-second cap of 1.5x the average: a scroll's burst may spend
		// more, but a line sized for the average never holds two seconds of it.
		int64_t bytes = (int64_t)e->bitrate * 3 / 16;
		double secs = 1.0;
		CFNumberRef b = CFNumberCreate(NULL, kCFNumberSInt64Type, &bytes);
		CFNumberRef s = CFNumberCreate(NULL, kCFNumberDoubleType, &secs);
		const void *vals[] = {b, s};
		CFArrayRef limits = CFArrayCreate(NULL, vals, 2, &kCFTypeArrayCallBacks);
		VTSessionSetProperty(e->vt, kVTCompressionPropertyKey_DataRateLimits, limits);
		CFRelease(limits);
		CFRelease(b);
		CFRelease(s);
	}
	if (e->fps > 0) set_num(e->vt, kVTCompressionPropertyKey_ExpectedFrameRate, e->fps);
}

static void release_session(cenc *e) {
	if (e->vt) {
		VTCompressionSessionCompleteFrames(e->vt, kCMTimeInvalid);
		VTCompressionSessionInvalidate(e->vt);
		CFRelease(e->vt);
		e->vt = NULL;
	}
	if (e->ctx) { CGContextRelease(e->ctx); e->ctx = NULL; }
	free(e->pixels); e->pixels = NULL;
	free(e->last); e->last = NULL;
	e->haveLast = 0;
}

enum { MODE_LOW_LATENCY = 1, MODE_REQUIRE_HW = 2 };

static VTCompressionSessionRef make_session(cenc *e, int w, int h, int mode) {
	CFMutableDictionaryRef spec = CFDictionaryCreateMutable(NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	CFDictionarySetValue(spec, kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder, kCFBooleanTrue);
	if (mode & MODE_REQUIRE_HW) CFDictionarySetValue(spec, kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder, kCFBooleanTrue);
	if (mode & MODE_LOW_LATENCY) {
		if (__builtin_available(macOS 11.3, *)) {
			CFDictionarySetValue(spec, kVTVideoEncoderSpecification_EnableLowLatencyRateControl, kCFBooleanTrue);
		}
	}
	int fmt = kCVPixelFormatType_32BGRA;
	CFNumberRef fmtN = CFNumberCreate(NULL, kCFNumberIntType, &fmt);
	CFNumberRef wN = CFNumberCreate(NULL, kCFNumberIntType, &w);
	CFNumberRef hN = CFNumberCreate(NULL, kCFNumberIntType, &h);
	CFDictionaryRef surface = CFDictionaryCreate(NULL, NULL, NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	const void *k[] = {kCVPixelBufferPixelFormatTypeKey, kCVPixelBufferWidthKey, kCVPixelBufferHeightKey, kCVPixelBufferIOSurfacePropertiesKey};
	const void *v[] = {fmtN, wN, hN, surface};
	CFDictionaryRef attrs = CFDictionaryCreate(NULL, k, v, 4, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	VTCompressionSessionRef vt = NULL;
	OSStatus st = VTCompressionSessionCreate(NULL, w, h, kCMVideoCodecType_H264, spec, attrs, NULL, on_encoded, e, &vt);
	CFRelease(attrs); CFRelease(surface); CFRelease(fmtN); CFRelease(wN); CFRelease(hN); CFRelease(spec);
	if (st != noErr || !vt) return NULL;
	VTSessionSetProperty(vt, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
	if (VTSessionSetProperty(vt, kVTCompressionPropertyKey_ProfileLevel, profile_level(e->profile)) != noErr) {
		VTCompressionSessionInvalidate(vt);
		CFRelease(vt);
		return NULL;
	}
	VTSessionSetProperty(vt, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
	// Key frames when the daemon asks for one (a new viewer, a broken chain), not on a clock.
	set_num(vt, kVTCompressionPropertyKey_MaxKeyFrameInterval, 36000);
	VTSessionSetProperty(vt, kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2);
	VTSessionSetProperty(vt, kVTCompressionPropertyKey_TransferFunction, kCVImageBufferTransferFunction_ITU_R_709_2);
	VTSessionSetProperty(vt, kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2);
	return vt;
}

// configure sets the encoder up for a canvas of w x h: a new session, a black canvas.
static int configure(cenc *e, int w, int h) {
	release_session(e);
	// The hardware with its low-latency rate control first, then the hardware
	// alone, then whatever the system has (a VM, a Mac whose engine is busy).
	static const int modes[] = {MODE_LOW_LATENCY | MODE_REQUIRE_HW, MODE_REQUIRE_HW, MODE_LOW_LATENCY, 0};
	for (int i = 0; i < 4 && !e->vt; i++) {
		e->mode = modes[i];
		e->vt = make_session(e, w, h, modes[i]);
	}
	if (!e->vt) return -1;
	e->w = w; e->h = h;
	apply_rate(e);
	VTCompressionSessionPrepareToEncodeFrames(e->vt);
	CFBooleanRef hw = NULL;
	e->hardware = (e->mode & MODE_REQUIRE_HW) != 0;
	if (!e->hardware && VTSessionCopyProperty(e->vt, kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, NULL, &hw) == noErr && hw) {
		e->hardware = hw == kCFBooleanTrue;
		CFRelease(hw);
	}
	e->pixels = calloc((size_t)w * h, 4);
	if (!e->pixels) return -1;
	CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
	e->ctx = CGBitmapContextCreate(e->pixels, w, h, 8, (size_t)w * 4, space, kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little);
	CGColorSpaceRelease(space);
	if (!e->ctx) return -1;
	CGContextSetInterpolationQuality(e->ctx, kCGInterpolationHigh);
	return 0;
}

static cenc *cenc_new(int profile, int bitrate, int fps) {
	cenc *e = calloc(1, sizeof(cenc));
	if (!e) return NULL;
	e->profile = profile; e->bitrate = bitrate; e->fps = fps;
	return e;
}

static void cenc_free(cenc *e) {
	if (!e) return;
	release_session(e);
	if (e->scaler) {
		VTPixelTransferSessionInvalidate(e->scaler);
		CFRelease(e->scaler);
	}
	free(e->out);
	free(e);
}

static void cenc_rate(cenc *e, int bitrate, int fps) {
	if (bitrate > 0) e->bitrate = bitrate;
	if (fps > 0) e->fps = fps;
	apply_rate(e);
}

// supported: a hardware session at this size can be made.
static int h264_supported(int profile, int w, int h) {
	cenc probe = {0};
	probe.profile = profile;
	VTCompressionSessionRef vt = make_session(&probe, w, h, 0);
	if (!vt) return 0;
	VTCompressionSessionInvalidate(vt);
	CFRelease(vt);
	return 1;
}

// copy_raw puts a decoded picture's pixels at the canvas's top left as they
// are: the screencast's JPEG is already sRGB, and converting it again (vImage
// or CGContextDrawImage, each with a colour-converter set up per call) cost
// 4-450 ms a frame where this costs about one. 1: done; 0: not a layout it
// knows (the caller draws it the slow way).
static int copy_raw(cenc *e, CGImageRef img, int w) {
	if (CGImageGetBitsPerComponent(img) != 8 || CGImageGetBitsPerPixel(img) != 32) return 0;
	CGImageAlphaInfo alpha = CGImageGetAlphaInfo(img);
	CGBitmapInfo order = CGImageGetBitmapInfo(img) & kCGBitmapByteOrderMask;
	// Where R, G, B sit in each 4-byte pixel, as stored.
	int r, g, b;
	int little = order == kCGBitmapByteOrder32Little;
	int first = alpha == kCGImageAlphaNoneSkipFirst || alpha == kCGImageAlphaFirst || alpha == kCGImageAlphaPremultipliedFirst;
	int last = alpha == kCGImageAlphaNoneSkipLast || alpha == kCGImageAlphaLast || alpha == kCGImageAlphaPremultipliedLast;
	if (!first && !last) return 0;
	if (order != kCGBitmapByteOrderDefault && order != kCGBitmapByteOrder32Big && !little) return 0;
	if (!little) { if (first) { r = 1; g = 2; b = 3; } else { r = 0; g = 1; b = 2; } }
	else { if (first) { r = 2; g = 1; b = 0; } else { r = 3; g = 2; b = 1; } }
	CGDataProviderRef provider = CGImageGetDataProvider(img);
	CFDataRef raw = provider ? CGDataProviderCopyData(provider) : NULL;
	if (!raw) return 0;
	size_t iw = CGImageGetWidth(img), ih = CGImageGetHeight(img), stride = CGImageGetBytesPerRow(img);
	if ((size_t)CFDataGetLength(raw) < stride * ih) { CFRelease(raw); return 0; }
	vImage_Buffer from = {.data = (void *)CFDataGetBytePtr(raw), .height = ih, .width = iw, .rowBytes = stride};
	vImage_Buffer into = {.data = e->pixels, .height = ih, .width = iw, .rowBytes = (size_t)w * 4};
	// The canvas is B, G, R, X in memory (32-bit little-endian, alpha skipped first).
	int x = 6 - r - g - b; // the remaining (unused) byte
	const uint8_t map[4] = {(uint8_t)b, (uint8_t)g, (uint8_t)r, (uint8_t)x};
	vImage_Error err = vImagePermuteChannels_ARGB8888(&from, &into, map, kvImageNoFlags);
	CFRelease(raw);
	return err == kvImageNoError;
}

static double now_ms(void) {
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
}

// encode_buffer encodes a picture of the session's size, whole: it is done when this returns.
static int encode_buffer(cenc *e, CVPixelBufferRef pb, int key, int64_t ts) {
	CVBufferSetAttachment(pb, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, kCVAttachmentMode_ShouldPropagate);
	CVBufferSetAttachment(pb, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, kCVAttachmentMode_ShouldPropagate);
	CVBufferSetAttachment(pb, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, kCVAttachmentMode_ShouldPropagate);
	CFDictionaryRef props = NULL;
	if (key) {
		const void *k[] = {kVTEncodeFrameOptionKey_ForceKeyFrame};
		const void *v[] = {kCFBooleanTrue};
		props = CFDictionaryCreate(NULL, k, v, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	}
	OSStatus st = VTCompressionSessionEncodeFrame(e->vt, pb, CMTimeMake(ts, 1000000), kCMTimeInvalid, props, NULL, NULL);
	if (props) CFRelease(props);
	if (st == noErr) st = VTCompressionSessionCompleteFrames(e->vt, kCMTimeInvalid);
	if (st == noErr && e->outStatus != 0) st = e->outStatus;
	if (st != noErr) release_session(e);
	return (int)st;
}

// cenc_encode_held encodes a stream's own picture (stream_held.go), filling w x h. No canvas and no
// copy: at its own size the encoder reads the surface it is in, through a buffer of ours about it
// (the marks above are the encoder's, and the stream's buffer is not ours to mark); at another size
// the system's scaler draws it into one of the encoder's.
static int cenc_encode_held(cenc *e, void *held, int key, int64_t ts, int w, int h) {
	CVPixelBufferRef src = (CVPixelBufferRef)held, pb = NULL;
	e->outLen = 0; e->outKey = 0; e->outStatus = 0;
	e->ms[0] = e->ms[1] = e->ms[2] = e->ms[3] = 0;
	double t0 = now_ms();
	if (!e->vt || e->w != w || e->h != h) {
		if (configure(e, w, h) != 0) return -3;
		key = 1;
	}
	IOSurfaceRef surface = CVPixelBufferGetIOSurface(src);
	if (surface && CVPixelBufferGetWidth(src) == (size_t)w && CVPixelBufferGetHeight(src) == (size_t)h) {
		if (CVPixelBufferCreateWithIOSurface(NULL, surface, NULL, &pb) != kCVReturnSuccess || !pb) return -5;
		CVBufferRemoveAttachment(pb, kCVImageBufferCGColorSpaceKey); // left on, the encoder converts the colours; a JPEG's go in as they are, and so do these
	} else {
		CVPixelBufferPoolRef pool = VTCompressionSessionGetPixelBufferPool(e->vt);
		if (!pool || CVPixelBufferPoolCreatePixelBuffer(NULL, pool, &pb) != kCVReturnSuccess || !pb) return -5;
		if (!e->scaler && VTPixelTransferSessionCreate(NULL, &e->scaler) != noErr) e->scaler = NULL;
		if (!e->scaler || VTPixelTransferSessionTransferImage(e->scaler, src, pb) != noErr) {
			CVPixelBufferRelease(pb);
			return -5;
		}
	}
	double t1 = now_ms();
	e->ms[1] = t1 - t0;
	int rc = encode_buffer(e, pb, key, ts);
	CVPixelBufferRelease(pb);
	e->ms[3] = now_ms() - t1;
	return rc;
}

// px_make is a picture in a buffer of the kind a stream's is, for the tests of the way above: rows
// of B, G, R, X, `stride` bytes each.
static void *px_make(const uint8_t *rows, size_t stride, int w, int h) {
	CFDictionaryRef surface = CFDictionaryCreate(NULL, NULL, NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	const void *k[] = {kCVPixelBufferIOSurfacePropertiesKey};
	const void *v[] = {surface};
	CFDictionaryRef attrs = CFDictionaryCreate(NULL, k, v, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	CVPixelBufferRef pb = NULL;
	CVReturn rc = CVPixelBufferCreate(NULL, (size_t)w, (size_t)h, kCVPixelFormatType_32BGRA, attrs, &pb);
	CFRelease(attrs);
	CFRelease(surface);
	if (rc != kCVReturnSuccess || !pb) return NULL;
	CVPixelBufferLockBaseAddress(pb, 0);
	uint8_t *dst = CVPixelBufferGetBaseAddress(pb);
	for (int y = 0; y < h; y++) memcpy(dst + (size_t)y * CVPixelBufferGetBytesPerRow(pb), rows + (size_t)y * stride, (size_t)w * 4);
	CVPixelBufferUnlockBaseAddress(pb, 0);
	return pb;
}
static void px_free(void *pb) { CVPixelBufferRelease((CVPixelBufferRef)pb); }

// cenc_encode draws the JPEG into the canvas and encodes it. 0: *out is the
// access unit (outLen 0: nothing to send); otherwise an error code.
static int cenc_encode(cenc *e, const void *src, size_t n, int key, int64_t ts, int w, int h,
                       int region, double sx, double sy, double sw, double sh,
                       double dx, double dy, double dw, double dh, int skipSame) {
	e->outLen = 0; e->outKey = 0; e->outStatus = 0;
	double t0 = now_ms();
	CFDataRef data = CFDataCreateWithBytesNoCopy(NULL, src, (CFIndex)n, kCFAllocatorNull);
	if (!data) return -2;
	CGImageSourceRef source = CGImageSourceCreateWithData(data, NULL);
	CFRelease(data);
	if (!source) return -2;
	// Decoded here, not lazily inside the draw: one read of the JPEG, timed as such.
	const void *dk[] = {kCGImageSourceShouldCacheImmediately};
	const void *dv[] = {kCFBooleanTrue};
	CFDictionaryRef decode = CFDictionaryCreate(NULL, dk, dv, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	CGImageRef img = CGImageSourceGetCount(source) > 0 ? CGImageSourceCreateImageAtIndex(source, 0, decode) : NULL;
	CFRelease(decode);
	CFRelease(source);
	if (!img) return -2;
	double t1 = now_ms();
	e->ms[0] = t1 - t0;
	if (!e->vt || e->w != w || e->h != h) {
		if (configure(e, w, h) != 0) { CGImageRelease(img); return -3; }
		key = 1;
	}
	double iw = (double)CGImageGetWidth(img), ih = (double)CGImageGetHeight(img);
	if (region) {
		if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) { CGImageRelease(img); return -4; }
		double kx = dw / sw, ky = dh / sh;
		double X = dx - sx * kx, Y = dy - sy * ky, W = iw * kx, H = ih * ky;
		CGContextSaveGState(e->ctx);
		CGContextClipToRect(e->ctx, CGRectMake(dx, (double)h - (dy + dh), dw, dh));
		CGContextDrawImage(e->ctx, CGRectMake(X, (double)h - (Y + H), W, H), img);
		CGContextRestoreGState(e->ctx);
	} else if (iw <= w && ih <= h && copy_raw(e, img, w)) {
		// The decoder's own pixels, channels reordered: no colour conversion.
	} else if (iw <= w && ih <= h) {
		// Unscaled at the top left; whatever the picture does not cover keeps its
		// last pixels. vImage writes the decoded rows straight into the canvas
		// (top-down, as the canvas is): CGContextDrawImage took 4-450 ms here.
		CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
		vImage_CGImageFormat format = {
			.bitsPerComponent = 8, .bitsPerPixel = 32, .colorSpace = space,
			.bitmapInfo = kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little,
			.renderingIntent = kCGRenderingIntentDefault,
		};
		vImage_Buffer into = {.data = e->pixels, .height = (vImagePixelCount)ih, .width = (vImagePixelCount)iw, .rowBytes = (size_t)w * 4};
		vImage_Error err = vImageBuffer_InitWithCGImage(&into, &format, NULL, img, kvImageNoAllocate);
		CGColorSpaceRelease(space);
		if (err != kvImageNoError) CGContextDrawImage(e->ctx, CGRectMake(0, (double)h - ih, iw, ih), img);
	} else {
		CGContextDrawImage(e->ctx, CGRectMake(0, (double)h - ih, iw, ih), img);
	}
	CGImageRelease(img);
	double t2 = now_ms();
	e->ms[1] = t2 - t1;
	e->ms[2] = e->ms[3] = 0;
	size_t bytes = (size_t)w * h * 4;
	if (skipSame) {
		int same = !key && e->haveLast && memcmp(e->last, e->pixels, bytes) == 0;
		if (!e->last) e->last = malloc(bytes);
		if (e->last) { memcpy(e->last, e->pixels, bytes); e->haveLast = 1; }
		if (same) return 0;
	}
	CVPixelBufferPoolRef pool = VTCompressionSessionGetPixelBufferPool(e->vt);
	CVPixelBufferRef pb = NULL;
	if (!pool || CVPixelBufferPoolCreatePixelBuffer(NULL, pool, &pb) != kCVReturnSuccess || !pb) return -5;
	CVPixelBufferLockBaseAddress(pb, 0);
	uint8_t *dst = CVPixelBufferGetBaseAddress(pb);
	size_t rowBytes = CVPixelBufferGetBytesPerRow(pb);
	size_t rows = CVPixelBufferGetHeight(pb), cols = CVPixelBufferGetWidth(pb);
	if (rows > (size_t)h) rows = (size_t)h;
	if (cols > (size_t)w) cols = (size_t)w;
	for (size_t y = 0; y < rows; y++) memcpy(dst + y * rowBytes, e->pixels + y * (size_t)w * 4, cols * 4);
	CVPixelBufferUnlockBaseAddress(pb, 0);
	double t3 = now_ms();
	e->ms[2] = t3 - t2;
	int rc = encode_buffer(e, pb, key, ts);
	CVPixelBufferRelease(pb);
	if (rc != 0) return rc;
	e->ms[3] = now_ms() - t3;
	return 0;
}
*/
import "C"

import (
	"fmt"
	"unsafe"
)

func profileCode(profile string) C.int {
	switch profile {
	case "baseline":
		return 0
	case "high":
		return 2
	}
	return 1
}

func h264Supported(profile string, w, h int) bool {
	return C.h264_supported(profileCode(profile), C.int(w), C.int(h)) == 1
}

type vtSession struct{ e *C.cenc }

func newH264(profile string, bitrate, framerate int) (h264Session, error) {
	e := C.cenc_new(profileCode(profile), C.int(bitrate), C.int(framerate))
	if e == nil {
		return nil, fmt.Errorf("the encoder could not be made")
	}
	return &vtSession{e}, nil
}

func (s *vtSession) Encode(jpeg []byte, key bool, ts int64, w, h int, region *H264Region) ([]byte, bool, error) {
	if s.e == nil {
		return nil, false, fmt.Errorf("This encoder is not open.")
	}
	var r H264Region
	isRegion := C.int(0)
	if region != nil {
		r, isRegion = *region, 1
	}
	k := C.int(0)
	if key {
		k = 1
	}
	skip := C.int(0)
	if r.SkipSame {
		skip = 1
	}
	rc := C.cenc_encode(s.e, unsafe.Pointer(&jpeg[0]), C.size_t(len(jpeg)), k, C.int64_t(ts), C.int(w), C.int(h), isRegion,
		C.double(r.Source[0]), C.double(r.Source[1]), C.double(r.Source[2]), C.double(r.Source[3]),
		C.double(r.Dest[0]), C.double(r.Dest[1]), C.double(r.Dest[2]), C.double(r.Dest[3]), skip)
	return s.made(int(rc), w, h)
}

// EncodeHeld encodes a picture still in its stream's memory.
func (s *vtSession) EncodeHeld(p heldPicture, key bool, ts int64, w, h int) ([]byte, bool, error) {
	if s.e == nil {
		return nil, false, fmt.Errorf("This encoder is not open.")
	}
	if p.Buffer == nil {
		return nil, false, fmt.Errorf("the picture to encode is empty")
	}
	k := C.int(0)
	if key {
		k = 1
	}
	return s.made(int(C.cenc_encode_held(s.e, p.Buffer, k, C.int64_t(ts), C.int(w), C.int(h))), w, h)
}

// made is what an encode left behind: its access unit, none, or why not.
func (s *vtSession) made(rc, w, h int) ([]byte, bool, error) {
	switch rc {
	case 0:
	case -2:
		return nil, false, fmt.Errorf("the picture to encode could not be read")
	case -3:
		return nil, false, fmt.Errorf("no H.264 encoder for %dx%d on this Mac", w, h)
	case -4:
		return nil, false, fmt.Errorf("a region needs a size")
	default:
		return nil, false, fmt.Errorf("the H.264 encoder failed (%d)", rc)
	}
	if s.e.outLen == 0 {
		return nil, false, nil
	}
	return C.GoBytes(unsafe.Pointer(s.e.out), C.int(s.e.outLen)), s.e.outKey == 1, nil
}

// newHeldPicture is a picture as a stream's is held, for the tests: BGRX rows of `stride` bytes.
func newHeldPicture(rows []byte, stride, w, h int) (heldPicture, error) {
	buf := C.px_make((*C.uint8_t)(unsafe.Pointer(&rows[0])), C.size_t(stride), C.int(w), C.int(h))
	if buf == nil {
		return heldPicture{}, fmt.Errorf("no buffer of %dx%d", w, h)
	}
	return heldPicture{Buffer: buf, Width: w, Height: h, Release: func() { C.px_free(buf) }}, nil
}

func (s *vtSession) Rate(bitrate, framerate int) {
	if s.e != nil {
		C.cenc_rate(s.e, C.int(bitrate), C.int(framerate))
	}
}

func (s *vtSession) Hardware() bool { return s.e != nil && s.e.hardware == 1 }

func (s *vtSession) Close() {
	if s.e != nil {
		C.cenc_free(s.e)
		s.e = nil
	}
}

// Stages is what the last encode cost, ms: decode, draw, copy, encode.
func (s *vtSession) Stages() [4]float64 {
	if s.e == nil {
		return [4]float64{}
	}
	return [4]float64{float64(s.e.ms[0]), float64(s.e.ms[1]), float64(s.e.ms[2]), float64(s.e.ms[3])}
}
