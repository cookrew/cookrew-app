//go:build darwin && !ios && cgo

package shell

/*
#cgo CFLAGS: -x objective-c -fobjc-arc -Wno-unguarded-availability-new
#cgo LDFLAGS: -framework CoreMedia -framework CoreVideo -framework CoreGraphics -framework ImageIO -framework Foundation -framework IOSurface
#import <Foundation/Foundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <IOSurface/IOSurface.h>
#include <os/lock.h>
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>

// ScreenCaptureKit is opened at run time, never linked: the app runs on macOS
// 12.0, and the framework came in 12.3 (a link to it would stop the app from
// starting at all there; cgo allows no -weak_framework). Its classes are
// looked up by name and its one constant by symbol.
static void *sck_lib(void) {
	static void *lib = NULL;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		lib = dlopen("/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit", RTLD_LAZY | RTLD_LOCAL);
	});
	return lib;
}
static Class sck_class(NSString *name) { return sck_lib() ? NSClassFromString(name) : nil; }
static NSString *sck_status_key(void) {
	void *lib = sck_lib();
	NSString *__unsafe_unretained *key = lib ? (NSString *__unsafe_unretained *)dlsym(lib, "SCStreamFrameInfoStatus") : NULL;
	return key ? *key : nil;
}

// What stands in the way of streaming, without asking anybody anything:
// 0 nothing, 1 a Mac older than 12.3, 2 no Screen Recording grant, 3 locked.
static int ck_blocked(void) {
	if (@available(macOS 12.3, *)) {
	} else {
		return 1;
	}
	if (!sck_class(@"SCStream") || !sck_status_key()) return 1;
	if (!CGPreflightScreenCaptureAccess()) return 2;
	int locked = 0;
	CFDictionaryRef session = CGSessionCopyCurrentDictionary();
	if (session) {
		CFBooleanRef v = CFDictionaryGetValue(session, CFSTR("CGSSessionScreenIsLocked"));
		locked = v && CFGetTypeID(v) == CFBooleanGetTypeID() && CFBooleanGetValue(v);
		CFRelease(session);
	}
	return locked ? 3 : 0;
}

// The display a region's middle is on, and its pixels a point; 0 when it is on none.
static uint32_t ck_display(double x, double y, double w, double h, double *scale, double *bx, double *by, double *bw, double *bh) {
	CGDirectDisplayID id = 0;
	uint32_t n = 0;
	if (CGGetDisplaysWithPoint(CGPointMake(x + w / 2, y + h / 2), 1, &id, &n) != kCGErrorSuccess || n == 0) return 0;
	CGRect b = CGDisplayBounds(id);
	*bx = b.origin.x; *by = b.origin.y; *bw = b.size.width; *bh = b.size.height;
	*scale = 1;
	CGDisplayModeRef mode = CGDisplayCopyDisplayMode(id);
	if (mode) {
		size_t pw = CGDisplayModeGetPixelWidth(mode);
		if (b.size.width > 0 && pw > 0) *scale = (double)pw / b.size.width;
		CGDisplayModeRelease(mode);
	}
	return id;
}

// A picture kept past its callback: the buffer retained, and its surface marked in use. The system
// makes the next pictures in the surfaces nobody uses, and a retained buffer alone does not say so:
// a still picture encoded again some time later was black (found by Alma, github.com/yetone/alma).
static CVPixelBufferRef px_keep(CVPixelBufferRef pb) {
	CVPixelBufferRetain(pb);
	IOSurfaceRef s = CVPixelBufferGetIOSurface(pb);
	if (s) IOSurfaceIncrementUseCount(s);
	return pb;
}
static void px_drop(CVPixelBufferRef pb) {
	IOSurfaceRef s = CVPixelBufferGetIOSurface(pb);
	if (s) IOSurfaceDecrementUseCount(s);
	CVPixelBufferRelease(pb);
}

API_AVAILABLE(macos(12.3))
@interface CKOut : NSObject <SCStreamOutput, SCStreamDelegate>
@end

@implementation CKOut {
@public
	os_unfair_lock lock;
	CVPixelBufferRef latest;
	uint64_t seq;
	int ended;
	dispatch_semaphore_t arrived;
}
- (instancetype)init {
	if ((self = [super init])) {
		lock = OS_UNFAIR_LOCK_INIT;
		arrived = dispatch_semaphore_create(0);
	}
	return self;
}
- (void)dealloc {
	if (latest) px_drop(latest);
}
// Only a frame in which something changed: an idle one repeats the last.
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
	if (type != SCStreamOutputTypeScreen || !CMSampleBufferIsValid(sample)) return;
	CFArrayRef att = CMSampleBufferGetSampleAttachmentsArray(sample, false);
	if (!att || CFArrayGetCount(att) == 0) return;
	NSDictionary *info = (__bridge NSDictionary *)CFArrayGetValueAtIndex(att, 0);
	NSString *key = sck_status_key();
	NSNumber *status = key ? info[key] : nil;
	if (!status || status.integerValue != SCFrameStatusComplete) return;
	CVPixelBufferRef pb = CMSampleBufferGetImageBuffer(sample);
	if (!pb) return;
	px_keep(pb);
	os_unfair_lock_lock(&lock);
	CVPixelBufferRef old = latest;
	latest = pb;
	seq += 1;
	os_unfair_lock_unlock(&lock);
	if (old) px_drop(old);
	dispatch_semaphore_signal(arrived);
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
	ended = 1;
	dispatch_semaphore_signal(arrived);
}
@end

typedef struct {
	void *stream; // SCStream, retained
	void *out;    // CKOut, retained
	void *queue;  // dispatch_queue_t, retained
	uint64_t sentSeq;
	void *jpeg;   // the last frame's JPEG, for a second asker of the same seq
	size_t jpegN;
	int w, h, quality;
} ckstream;

// ck_start streams the region (global points) of display `id` at w x h
// pixels. 0, or: 3 the display is not there to stream (locked, asleep),
// 4 the system refused, 5 it did not answer.
static int ck_start(ckstream *s, uint32_t id, double sx, double sy, double sw, double sh, int w, int h) API_AVAILABLE(macos(12.3)) {
	__block SCShareableContent *content = nil;
	dispatch_semaphore_t got = dispatch_semaphore_create(0);
	Class shareable = sck_class(@"SCShareableContent");
	if (!shareable) return 4;
	[shareable getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES completionHandler:^(SCShareableContent *c, NSError *e) {
		content = c;
		dispatch_semaphore_signal(got);
	}];
	if (dispatch_semaphore_wait(got, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) != 0) return 5;
	SCDisplay *display = nil;
	for (SCDisplay *d in content.displays) {
		if (d.displayID == id) display = d;
	}
	if (!display) return 3;
	SCContentFilter *filter = [[sck_class(@"SCContentFilter") alloc] initWithDisplay:display excludingWindows:@[]];
	SCStreamConfiguration *config = [[sck_class(@"SCStreamConfiguration") alloc] init];
	config.width = (size_t)w;
	config.height = (size_t)h;
	config.sourceRect = CGRectMake(sx, sy, sw, sh);
	config.minimumFrameInterval = CMTimeMake(1, 30);
	config.pixelFormat = kCVPixelFormatType_32BGRA;
	config.colorSpaceName = kCGColorSpaceSRGB;
	config.showsCursor = NO; // as screencapture -x: the viewer draws its own pointer
	config.queueDepth = 5; // the newest is always kept, and one more while it is encoded (ck_hold)
	CKOut *out = [[CKOut alloc] init];
	SCStream *stream = [[sck_class(@"SCStream") alloc] initWithFilter:filter configuration:config delegate:out];
	dispatch_queue_t queue = dispatch_queue_create("dev.cookrew.stream", DISPATCH_QUEUE_SERIAL);
	NSError *err = nil;
	if (![stream addStreamOutput:out type:SCStreamOutputTypeScreen sampleHandlerQueue:queue error:&err]) return 4;
	__block NSError *startErr = nil;
	dispatch_semaphore_t started = dispatch_semaphore_create(0);
	[stream startCaptureWithCompletionHandler:^(NSError *e) {
		startErr = e;
		dispatch_semaphore_signal(started);
	}];
	if (dispatch_semaphore_wait(started, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) != 0) return 5;
	if (startErr) return 4;
	s->stream = (__bridge_retained void *)stream;
	s->out = (__bridge_retained void *)out;
	s->queue = (__bridge_retained void *)queue;
	s->w = w;
	s->h = h;
	return 0;
}

static void ck_stop(ckstream *s) API_AVAILABLE(macos(12.3)) {
	if (s->stream) {
		SCStream *stream = (__bridge_transfer SCStream *)s->stream;
		dispatch_semaphore_t done = dispatch_semaphore_create(0);
		[stream stopCaptureWithCompletionHandler:^(NSError *e) { dispatch_semaphore_signal(done); }];
		dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC));
		s->stream = NULL;
	}
	if (s->out) { CKOut *out = (__bridge_transfer CKOut *)s->out; (void)out; s->out = NULL; }
	if (s->queue) { dispatch_queue_t q = (__bridge_transfer dispatch_queue_t)s->queue; (void)q; s->queue = NULL; }
	free(s->jpeg);
	s->jpeg = NULL;
	s->jpegN = 0;
}

static int jpeg_of(CVPixelBufferRef pb, int quality, void **out, size_t *n, int *w, int *h) {
	int rc = 1;
	CVPixelBufferLockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
	void *base = CVPixelBufferGetBaseAddress(pb);
	size_t rb = CVPixelBufferGetBytesPerRow(pb);
	size_t pw = CVPixelBufferGetWidth(pb), ph = CVPixelBufferGetHeight(pb);
	CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
	CGDataProviderRef provider = base ? CGDataProviderCreateWithData(NULL, base, rb * ph, NULL) : NULL;
	CGImageRef img = provider ? CGImageCreate(pw, ph, 8, 32, rb, space, kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little, provider, NULL, false, kCGRenderingIntentDefault) : NULL;
	CFMutableDataRef data = CFDataCreateMutable(NULL, 0);
	CGImageDestinationRef dest = img ? CGImageDestinationCreateWithData(data, CFSTR("public.jpeg"), 1, NULL) : NULL;
	if (dest) {
		double q = (double)quality / 100.0;
		CFNumberRef qn = CFNumberCreate(NULL, kCFNumberDoubleType, &q);
		const void *k[] = {kCGImageDestinationLossyCompressionQuality};
		const void *v[] = {qn};
		CFDictionaryRef props = CFDictionaryCreate(NULL, k, v, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
		CGImageDestinationAddImage(dest, img, props);
		CFRelease(props);
		CFRelease(qn);
		if (CGImageDestinationFinalize(dest)) {
			*n = (size_t)CFDataGetLength(data);
			*out = malloc(*n);
			if (*out) {
				memcpy(*out, CFDataGetBytePtr(data), *n);
				*w = (int)pw;
				*h = (int)ph;
				rc = 0;
			}
		}
		CFRelease(dest);
	}
	CFRelease(data);
	if (img) CGImageRelease(img);
	if (provider) CGDataProviderRelease(provider);
	CGColorSpaceRelease(space);
	CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
	return rc;
}

// ck_frame: 0 a new JPEG in s->jpeg (seq in *seq), 1 nothing new since `since`,
// 2 no frame came in waitMs, 3 the system ended the stream, 6 encoding failed.
static int ck_frame(ckstream *s, uint64_t since, int quality, int waitMs, uint64_t *seq) API_AVAILABLE(macos(12.3)) {
	CKOut *out = (__bridge CKOut *)s->out;
	if (!out) return 3;
	os_unfair_lock_lock(&out->lock);
	CVPixelBufferRef pb = out->latest;
	uint64_t now = out->seq;
	os_unfair_lock_unlock(&out->lock);
	if (!pb) {
		dispatch_semaphore_wait(out->arrived, dispatch_time(DISPATCH_TIME_NOW, (int64_t)waitMs * NSEC_PER_MSEC));
		os_unfair_lock_lock(&out->lock);
		pb = out->latest;
		now = out->seq;
		os_unfair_lock_unlock(&out->lock);
	}
	if (out->ended) return 3;
	if (!pb) return 2;
	*seq = now;
	if (now == since) return 1;
	if (now == s->sentSeq && s->jpeg && quality == s->quality) return 0;
	os_unfair_lock_lock(&out->lock);
	pb = px_keep(out->latest); // a newer one lets go of it while it is read here
	now = out->seq;
	os_unfair_lock_unlock(&out->lock);
	void *jpeg = NULL;
	size_t n = 0;
	int w = 0, h = 0;
	int rc = jpeg_of(pb, quality, &jpeg, &n, &w, &h);
	px_drop(pb);
	if (rc != 0) return 6;
	free(s->jpeg);
	s->jpeg = jpeg;
	s->jpegN = n;
	s->w = w;
	s->h = h;
	s->quality = quality;
	s->sentSeq = now;
	*seq = now;
	return 0;
}

// ck_hold: the newest picture itself, kept for the caller (ck_let), its seq and size. 0, or as ck_frame: 2, 3.
static int ck_hold(ckstream *s, int waitMs, CVPixelBufferRef *kept, uint64_t *seq, int *w, int *h) API_AVAILABLE(macos(12.3)) {
	CKOut *out = (__bridge CKOut *)s->out;
	if (!out) return 3;
	for (int tries = 0; tries < 2 && !*kept; tries++) {
		os_unfair_lock_lock(&out->lock);
		if (out->latest) {
			*kept = px_keep(out->latest);
			*seq = out->seq;
		}
		os_unfair_lock_unlock(&out->lock);
		if (!*kept && tries == 0) dispatch_semaphore_wait(out->arrived, dispatch_time(DISPATCH_TIME_NOW, (int64_t)waitMs * NSEC_PER_MSEC));
	}
	if (out->ended) {
		if (*kept) px_drop(*kept);
		*kept = NULL;
		return 3;
	}
	if (!*kept) return 2;
	*w = (int)CVPixelBufferGetWidth(*kept);
	*h = (int)CVPixelBufferGetHeight(*kept);
	return 0;
}
static int ck_hold12(ckstream *s, int waitMs, void **kept, uint64_t *seq, int *w, int *h) {
	*kept = NULL;
	if (@available(macOS 12.3, *)) return ck_hold(s, waitMs, (CVPixelBufferRef *)kept, seq, w, h);
	return 3;
}
static void ck_let(void *pb) { px_drop((CVPixelBufferRef)pb); }
static int ck_jpeg(void *pb, int quality, void **out, size_t *n) {
	int w = 0, h = 0;
	return jpeg_of((CVPixelBufferRef)pb, quality, out, n, &w, &h);
}

enum { GRID = 16 };
// ck_grid: a picture seen from afar, GRID x GRID places of it in B, G, R: what tells a picture from
// one taken away, for a few hundred pixels read. 0 when it could not be read.
static int ck_grid(void *buf, uint8_t *grid) {
	CVPixelBufferRef pb = (CVPixelBufferRef)buf;
	if (CVPixelBufferLockBaseAddress(pb, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) return 0;
	const uint8_t *base = CVPixelBufferGetBaseAddress(pb);
	size_t rb = CVPixelBufferGetBytesPerRow(pb), w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb);
	int ok = base && w >= GRID && h >= GRID;
	for (size_t y = 0; ok && y < GRID; y++) {
		for (size_t x = 0; x < GRID; x++) {
			const uint8_t *px = base + (y * h / GRID + h / (2 * GRID)) * rb + (x * w / GRID + w / (2 * GRID)) * 4;
			memcpy(grid + (y * GRID + x) * 3, px, 3);
		}
	}
	CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
	return ok;
}

static int ck_blocked_now(void) { return ck_blocked(); }
static ckstream *ck_new(void) { return calloc(1, sizeof(ckstream)); }
static int ck_start12(ckstream *s, uint32_t id, double sx, double sy, double sw, double sh, int w, int h) {
	if (@available(macOS 12.3, *)) return ck_start(s, id, sx, sy, sw, sh, w, h);
	return 1;
}
static void ck_free(ckstream *s) {
	if (@available(macOS 12.3, *)) ck_stop(s);
	free(s);
}
static int ck_frame12(ckstream *s, uint64_t since, int quality, int waitMs, uint64_t *seq) {
	if (@available(macOS 12.3, *)) return ck_frame(s, since, quality, waitMs, seq);
	return 3;
}
*/
import "C"

import (
	"fmt"
	"math"
	"time"
	"unsafe"
)

// streamFirstFrameMs is how long a new stream may take to give its first frame.
const streamFirstFrameMs = 1500

func streamBlocked() error {
	switch C.ck_blocked_now() {
	case 1:
		return unavailable("ScreenCaptureKit needs macOS 12.3")
	case 2:
		return unavailable("no Screen Recording grant")
	case 3:
		return unavailable("the screen is locked")
	}
	return nil
}

type sckStream struct {
	s      *C.ckstream
	region Rect // in the display's own points
	seen   heldSight
}

func openScreenStream(req StreamRequest) (screenStream, error) {
	if err := streamBlocked(); err != nil {
		return nil, err
	}
	r := req.Rect
	var scale, bx, by, bw, bh C.double
	id := C.ck_display(C.double(r.X), C.double(r.Y), C.double(r.W), C.double(r.H), &scale, &bx, &by, &bw, &bh)
	if id == 0 {
		return nil, unavailable("the region is on no display")
	}
	// The region in the display's points, clipped to it.
	x0, y0 := math.Max(r.X, float64(bx)), math.Max(r.Y, float64(by))
	x1, y1 := math.Min(r.X+r.W, float64(bx+bw)), math.Min(r.Y+r.H, float64(by+bh))
	if x1-x0 < 1 || y1-y0 < 1 {
		return nil, unavailable("the region is on no display")
	}
	w, h := fitSize(x1-x0, y1-y0, float64(scale), req.MaxSide)
	s := C.ck_new()
	if s == nil {
		return nil, fmt.Errorf("no memory for a stream")
	}
	switch rc := C.ck_start12(s, id, C.double(x0-float64(bx)), C.double(y0-float64(by)), C.double(x1-x0), C.double(y1-y0), C.int(w), C.int(h)); rc {
	case 0:
	case 1:
		C.ck_free(s)
		return nil, unavailable("ScreenCaptureKit needs macOS 12.3")
	case 3:
		C.ck_free(s)
		return nil, unavailable("the display is not there to stream (locked or asleep)")
	case 5:
		C.ck_free(s)
		return nil, unavailable("ScreenCaptureKit did not answer")
	default:
		C.ck_free(s)
		return nil, unavailable("ScreenCaptureKit refused the stream")
	}
	return &sckStream{s: s, region: Rect{X: x0 - float64(bx), Y: y0 - float64(by), W: x1 - x0, H: y1 - y0}}, nil
}

func (st *sckStream) Frame(req StreamRequest) (StreamFrame, error) {
	if st.s == nil {
		return StreamFrame{}, unavailable("the stream ended")
	}
	// The lock comes down over a running stream: its last frame is not the screen now.
	if err := streamBlocked(); err != nil {
		return StreamFrame{}, err
	}
	if req.Named {
		p, err := st.Hold()
		if err != nil {
			return StreamFrame{}, err
		}
		defer p.Release()
		return StreamFrame{Same: p.Seq == req.Since, Named: true, Seq: p.Seq, Width: p.Width, Height: p.Height}, nil
	}
	var seq C.uint64_t
	switch rc := C.ck_frame12(st.s, C.uint64_t(req.Since), C.int(req.Quality), streamFirstFrameMs, &seq); rc {
	case 0:
		return StreamFrame{JPEG: C.GoBytes(st.s.jpeg, C.int(st.s.jpegN)), Seq: uint64(seq), Width: int(st.s.w), Height: int(st.s.h)}, nil
	case 1:
		return StreamFrame{Same: true, Seq: uint64(seq)}, nil
	case 2:
		return StreamFrame{}, unavailable("no frame came")
	case 3:
		return StreamFrame{}, unavailable("the system ended the stream")
	default:
		return StreamFrame{}, fmt.Errorf("the streamed frame could not be encoded")
	}
}

// Hold keeps the newest picture for the caller, behind the check a frame has.
func (st *sckStream) Hold() (heldPicture, error) {
	if st.s == nil {
		return heldPicture{}, unavailable("the stream ended")
	}
	if err := streamBlocked(); err != nil {
		return heldPicture{}, err
	}
	var buf unsafe.Pointer
	var seq C.uint64_t
	var w, h C.int
	switch rc := C.ck_hold12(st.s, streamFirstFrameMs, &buf, &seq, &w, &h); rc {
	case 0:
	case 2:
		return heldPicture{}, unavailable("no frame came")
	default:
		return heldPicture{}, unavailable("the system ended the stream")
	}
	p := heldPicture{Buffer: buf, Seq: uint64(seq), Width: int(w), Height: int(h), Release: func() { C.ck_let(buf) }}
	if !st.seen.still(p.Seq, time.Now(), func() ([]byte, bool) { return gridOf(buf) }) {
		p.Release()
		return heldPicture{}, unavailable(pictureTaken)
	}
	return p, nil
}

func (st *sckStream) JPEG(p heldPicture, quality int) ([]byte, error) {
	return jpegOfBuffer(p.Buffer, quality)
}

// gridOf is ck_grid's look at a buffer.
func gridOf(buf unsafe.Pointer) ([]byte, bool) {
	grid := make([]byte, C.GRID*C.GRID*3)
	return grid, C.ck_grid(buf, (*C.uint8_t)(unsafe.Pointer(&grid[0]))) == 1
}

// jpegOfBuffer is a buffer as today's path reads and writes it.
func jpegOfBuffer(buf unsafe.Pointer, quality int) ([]byte, error) {
	var out unsafe.Pointer
	var n C.size_t
	if C.ck_jpeg(buf, C.int(quality), &out, &n) != 0 {
		return nil, fmt.Errorf("the streamed frame could not be encoded")
	}
	defer C.free(out)
	return C.GoBytes(out, C.int(n)), nil
}

func (st *sckStream) Stop() {
	if st.s != nil {
		C.ck_free(st.s)
		st.s = nil
	}
}

// streamPossible says, asking nobody, whether this process could stream now (tests).
func streamPossible() bool { return streamBlocked() == nil }

var _ = unsafe.Pointer(nil)
