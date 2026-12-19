//go:build darwin && cgo

package h264dec

/*
#cgo LDFLAGS: -framework VideoToolbox -framework CoreMedia -framework CoreVideo -framework CoreFoundation -framework Accelerate
#include <VideoToolbox/VideoToolbox.h>
#include <CoreMedia/CoreMedia.h>
#include <CoreVideo/CoreVideo.h>
#include <Accelerate/Accelerate.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
	VTDecompressionSessionRef vt;
	CMVideoFormatDescriptionRef fmt;
	uint8_t *rgba;
	int w, h, got, status;
} cdec;

// The picture, BGRA from the decoder, into RGBA for Go's image.RGBA.
static void on_decoded(void *ref, void *frameRef, OSStatus status, VTDecodeInfoFlags flags, CVImageBufferRef img, CMTime pts, CMTime dur) {
	cdec *d = (cdec *)ref;
	if (status != noErr) { d->status = (int)status; return; }
	if (!img) return;
	CVPixelBufferLockBaseAddress(img, kCVPixelBufferLock_ReadOnly);
	int w = (int)CVPixelBufferGetWidth(img), h = (int)CVPixelBufferGetHeight(img);
	if (w != d->w || h != d->h || !d->rgba) {
		free(d->rgba);
		d->rgba = malloc((size_t)w * h * 4);
		d->w = w;
		d->h = h;
	}
	if (d->rgba) {
		vImage_Buffer from = {.data = CVPixelBufferGetBaseAddress(img), .height = (vImagePixelCount)h, .width = (vImagePixelCount)w, .rowBytes = CVPixelBufferGetBytesPerRow(img)};
		vImage_Buffer into = {.data = d->rgba, .height = (vImagePixelCount)h, .width = (vImagePixelCount)w, .rowBytes = (size_t)w * 4};
		const uint8_t map[4] = {2, 1, 0, 3};
		if (vImagePermuteChannels_ARGB8888(&from, &into, map, kvImageNoFlags) == kvImageNoError) {
			// Opaque: the picture has no alpha of its own.
			for (size_t i = 3; i < (size_t)w * h * 4; i += 4) d->rgba[i] = 255;
			d->got = 1;
		}
	}
	CVPixelBufferUnlockBaseAddress(img, kCVPixelBufferLock_ReadOnly);
}

static void drop_session(cdec *d) {
	if (d->vt) {
		VTDecompressionSessionWaitForAsynchronousFrames(d->vt);
		VTDecompressionSessionInvalidate(d->vt);
		CFRelease(d->vt);
		d->vt = NULL;
	}
	if (d->fmt) { CFRelease(d->fmt); d->fmt = NULL; }
}

static cdec *cdec_new(void) { return calloc(1, sizeof(cdec)); }

static void cdec_free(cdec *d) {
	if (!d) return;
	drop_session(d);
	free(d->rgba);
	free(d);
}

// cdec_params: a key frame's SPS and PPS. A session for them, unless the one
// there already decodes them. 0, or an error code.
static int cdec_params(cdec *d, const uint8_t *sps, size_t spsN, const uint8_t *pps, size_t ppsN) {
	const uint8_t *sets[2] = {sps, pps};
	const size_t sizes[2] = {spsN, ppsN};
	CMVideoFormatDescriptionRef fmt = NULL;
	OSStatus st = CMVideoFormatDescriptionCreateFromH264ParameterSets(NULL, 2, sets, sizes, 4, &fmt);
	if (st != noErr || !fmt) return st ? (int)st : -1;
	if (d->vt && d->fmt && VTDecompressionSessionCanAcceptFormatDescription(d->vt, fmt)) {
		CFRelease(d->fmt);
		d->fmt = fmt;
		return 0;
	}
	drop_session(d);
	d->fmt = fmt;
	int pf = kCVPixelFormatType_32BGRA;
	CFNumberRef pfN = CFNumberCreate(NULL, kCFNumberIntType, &pf);
	const void *k[] = {kCVPixelBufferPixelFormatTypeKey};
	const void *v[] = {pfN};
	CFDictionaryRef attrs = CFDictionaryCreate(NULL, k, v, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	CFRelease(pfN);
	VTDecompressionOutputCallbackRecord cb = {on_decoded, d};
	st = VTDecompressionSessionCreate(NULL, fmt, NULL, attrs, &cb, &d->vt);
	CFRelease(attrs);
	if (st != noErr || !d->vt) { d->vt = NULL; return st ? (int)st : -1; }
	VTSessionSetProperty(d->vt, kVTDecompressionPropertyKey_RealTime, kCFBooleanTrue);
	return 0;
}

// cdec_decode: the picture's NALs, length-prefixed (AVCC), decoded now. 0 and
// d->got when a picture came out; otherwise an error code.
static int cdec_decode(cdec *d, const uint8_t *avcc, size_t n) {
	d->got = 0;
	d->status = 0;
	if (!d->vt || !d->fmt) return -10;
	CMBlockBufferRef block = NULL;
	OSStatus st = CMBlockBufferCreateWithMemoryBlock(NULL, NULL, n, NULL, NULL, 0, n, 0, &block);
	if (st != kCMBlockBufferNoErr) return (int)st;
	st = CMBlockBufferReplaceDataBytes(avcc, block, 0, n);
	if (st != kCMBlockBufferNoErr) { CFRelease(block); return (int)st; }
	CMSampleBufferRef sample = NULL;
	const size_t sizes[1] = {n};
	st = CMSampleBufferCreateReady(NULL, block, d->fmt, 1, 0, NULL, 1, sizes, &sample);
	CFRelease(block);
	if (st != noErr || !sample) return st ? (int)st : -1;
	VTDecodeInfoFlags info = 0;
	st = VTDecompressionSessionDecodeFrame(d->vt, sample, 0, NULL, &info);
	CFRelease(sample);
	if (st == noErr) VTDecompressionSessionWaitForAsynchronousFrames(d->vt);
	if (st != noErr) {
		// A session the system took away (an app sent to the background on iOS): the next key makes another.
		if (st == kVTInvalidSessionErr) drop_session(d);
		return (int)st;
	}
	return d->status;
}
*/
import "C"

import (
	"encoding/binary"
	"fmt"
	"image"
	"unsafe"
)

// Available says whether this system decodes the live view.
func Available() bool { return true }

type vtDecoder struct {
	d *C.cdec
}

// New is a decoder for one line.
func New() (Decoder, error) {
	d := C.cdec_new()
	if d == nil {
		return nil, fmt.Errorf("h264dec: no memory")
	}
	return &vtDecoder{d: d}, nil
}

func (v *vtDecoder) Decode(au []byte) (*image.RGBA, error) {
	if v.d == nil {
		return nil, fmt.Errorf("h264dec: closed")
	}
	var sps, pps []byte
	var avcc []byte
	for _, nal := range NALs(au) {
		if len(nal) == 0 {
			continue
		}
		switch nal[0] & 0x1f {
		case 7:
			sps = nal
		case 8:
			pps = nal
		case 9: // an access unit delimiter: the sample is the AU already
		default:
			avcc = binary.BigEndian.AppendUint32(avcc, uint32(len(nal)))
			avcc = append(avcc, nal...)
		}
	}
	if sps != nil && pps != nil {
		if rc := C.cdec_params(v.d, (*C.uint8_t)(unsafe.Pointer(&sps[0])), C.size_t(len(sps)), (*C.uint8_t)(unsafe.Pointer(&pps[0])), C.size_t(len(pps))); rc != 0 {
			return nil, fmt.Errorf("h264dec: parameter sets refused (%d)", int(rc))
		}
	}
	if len(avcc) == 0 {
		return nil, nil
	}
	switch rc := C.cdec_decode(v.d, (*C.uint8_t)(unsafe.Pointer(&avcc[0])), C.size_t(len(avcc))); rc {
	case 0:
	case -10:
		return nil, ErrNoParameterSets
	default:
		return nil, fmt.Errorf("h264dec: decode failed (%d)", int(rc))
	}
	if v.d.got == 0 {
		return nil, nil
	}
	w, h := int(v.d.w), int(v.d.h)
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	copy(img.Pix, unsafe.Slice((*byte)(unsafe.Pointer(v.d.rgba)), w*h*4))
	return img, nil
}

func (v *vtDecoder) Close() {
	if v.d != nil {
		C.cdec_free(v.d)
		v.d = nil
	}
}
