//go:build android && cgo

package h264dec

/*
#cgo LDFLAGS: -lmediandk
#include <media/NdkMediaCodec.h>
#include <media/NdkMediaFormat.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum { MDEC_IMAGE_MAX = 128 };

// One line's decoder: the system's own (MediaCodec), its pictures read as bytes.
typedef struct {
	AMediaCodec *codec;
	int64_t pts;
	// How the codec lays a picture out, as it last said (mdec_layout).
	int32_t format, width, height, stride, slice;
	int32_t crop_left, crop_top, crop_right, crop_bottom, cropped;
	// The format's "image-data" (a MediaImage2), when it has one: where each plane is.
	uint8_t image[MDEC_IMAGE_MAX];
	size_t image_len;
	uint8_t *out;
	size_t out_cap, out_len;
} mdec;

// A unit waits this long for its picture, in steps: the live view's stream has
// no reordering, so the picture of a unit comes right after it.
enum { MDEC_IN_WAIT_US = 100000, MDEC_OUT_STEP_US = 5000, MDEC_OUT_STEPS = 40 };

static mdec *mdec_new(void) { return (mdec *)calloc(1, sizeof(mdec)); }

static void mdec_stop(mdec *d) {
	if (d->codec) {
		AMediaCodec_stop(d->codec);
		AMediaCodec_delete(d->codec);
		d->codec = NULL;
	}
}

static void mdec_free(mdec *d) {
	if (!d) return;
	mdec_stop(d);
	free(d->out);
	free(d);
}

static void mdec_layout(mdec *d) {
	AMediaFormat *f = AMediaCodec_getOutputFormat(d->codec);
	if (!f) return;
	int32_t v = 0;
	if (AMediaFormat_getInt32(f, "color-format", &v)) d->format = v;
	if (AMediaFormat_getInt32(f, "width", &v)) d->width = v;
	if (AMediaFormat_getInt32(f, "height", &v)) d->height = v;
	d->stride = AMediaFormat_getInt32(f, "stride", &v) ? v : 0;
	d->slice = AMediaFormat_getInt32(f, "slice-height", &v) ? v : 0;
	int32_t l = 0, t = 0, r = 0, b = 0;
	d->cropped = AMediaFormat_getInt32(f, "crop-left", &l) && AMediaFormat_getInt32(f, "crop-top", &t) &&
		AMediaFormat_getInt32(f, "crop-right", &r) && AMediaFormat_getInt32(f, "crop-bottom", &b);
	d->crop_left = l; d->crop_top = t; d->crop_right = r; d->crop_bottom = b;
	void *image = NULL;
	size_t image_len = 0;
	d->image_len = 0;
	if (AMediaFormat_getBuffer(f, "image-data", &image, &image_len) && image && image_len > 0 && image_len <= MDEC_IMAGE_MAX) {
		memcpy(d->image, image, image_len);
		d->image_len = image_len;
	}
	AMediaFormat_delete(f);
}

// The parameter sets (each with its start code) and the size they declare: a new codec for them.
static int mdec_params(mdec *d, const uint8_t *sps, size_t nsps, const uint8_t *pps, size_t npps, int w, int h) {
	mdec_stop(d);
	AMediaCodec *c = AMediaCodec_createDecoderByType("video/avc");
	if (!c) return -1;
	AMediaFormat *f = AMediaFormat_new();
	if (!f) { AMediaCodec_delete(c); return -1; }
	AMediaFormat_setString(f, "mime", "video/avc");
	AMediaFormat_setInt32(f, "width", w);
	AMediaFormat_setInt32(f, "height", h);
	AMediaFormat_setInt32(f, "low-latency", 1);
	AMediaFormat_setBuffer(f, "csd-0", (void *)sps, nsps);
	AMediaFormat_setBuffer(f, "csd-1", (void *)pps, npps);
	media_status_t rc = AMediaCodec_configure(c, f, NULL, NULL, 0);
	AMediaFormat_delete(f);
	if (rc != AMEDIA_OK) { AMediaCodec_delete(c); return -2; }
	if (AMediaCodec_start(c) != AMEDIA_OK) { AMediaCodec_delete(c); return -3; }
	d->codec = c;
	d->pts = 0;
	d->format = 0; d->width = w; d->height = h; d->stride = 0; d->slice = 0; d->cropped = 0; d->image_len = 0;
	return 0;
}

// One access unit in, the newest picture out: 0 with out_len > 0 for a picture, 0 with none yet, below 0 a failure.
static int mdec_decode(mdec *d, const uint8_t *au, size_t n) {
	if (!d->codec) return -10;
	ssize_t in = AMediaCodec_dequeueInputBuffer(d->codec, MDEC_IN_WAIT_US);
	if (in < 0) return -11;
	size_t cap = 0;
	uint8_t *buf = AMediaCodec_getInputBuffer(d->codec, (size_t)in, &cap);
	if (!buf || cap < n) {
		AMediaCodec_queueInputBuffer(d->codec, (size_t)in, 0, 0, (uint64_t)d->pts, 0);
		return -12;
	}
	memcpy(buf, au, n);
	d->pts += 100000;
	if (AMediaCodec_queueInputBuffer(d->codec, (size_t)in, 0, n, (uint64_t)d->pts, 0) != AMEDIA_OK) return -13;
	d->out_len = 0;
	for (int step = 0; step < MDEC_OUT_STEPS; step++) {
		AMediaCodecBufferInfo info;
		// Once a picture is in hand, only what is already waiting is taken: the newest wins.
		ssize_t out = AMediaCodec_dequeueOutputBuffer(d->codec, &info, d->out_len > 0 ? 0 : MDEC_OUT_STEP_US);
		if (out == AMEDIACODEC_INFO_OUTPUT_FORMAT_CHANGED) { mdec_layout(d); continue; }
		if (out == AMEDIACODEC_INFO_OUTPUT_BUFFERS_CHANGED) continue;
		if (out == AMEDIACODEC_INFO_TRY_AGAIN_LATER) {
			if (d->out_len > 0) return 0;
			continue;
		}
		if (out < 0) return -14;
		size_t size = 0;
		uint8_t *p = AMediaCodec_getOutputBuffer(d->codec, (size_t)out, &size);
		int rc = 0;
		if (p && info.size > 0 && info.offset >= 0 && (size_t)info.offset + (size_t)info.size <= size) {
			if (d->out_cap < (size_t)info.size) {
				uint8_t *grown = (uint8_t *)realloc(d->out, (size_t)info.size);
				if (!grown) rc = -15;
				else { d->out = grown; d->out_cap = (size_t)info.size; }
			}
			if (rc == 0) {
				memcpy(d->out, p + info.offset, (size_t)info.size);
				d->out_len = (size_t)info.size;
				if (d->format == 0) mdec_layout(d); // a codec that never said its format changed
			}
		}
		AMediaCodec_releaseOutputBuffer(d->codec, (size_t)out, false);
		if (rc != 0) return rc;
	}
	return 0;
}
*/
import "C"

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"unsafe"
)

// Available says whether this system decodes the live view.
func Available() bool { return true }

// ndkDryUnits is how many units in a row may make no picture before the
// decoder says it failed: the view then asks for a key frame, and after a few
// of those takes JPEG again (cast_video.go), rather than stay blank.
const ndkDryUnits = 5

// ndkFallbackSide is the size asked of the codec when the SPS could not be read: the stream corrects it.
const ndkFallbackW, ndkFallbackH = 1920, 1080

var annexBStart = []byte{0, 0, 0, 1}

type ndkDecoder struct {
	d        *C.mdec
	sps, pps []byte
	dry      int
}

// New is a decoder for one line.
func New() (Decoder, error) {
	d := C.mdec_new()
	if d == nil {
		return nil, errors.New("h264dec: no memory")
	}
	return &ndkDecoder{d: d}, nil
}

func (v *ndkDecoder) Decode(au []byte) (*image.RGBA, error) {
	if v.d == nil {
		return nil, errors.New("h264dec: closed")
	}
	var sps, pps []byte
	picture := false
	for _, nal := range NALs(au) {
		if len(nal) == 0 {
			continue
		}
		switch nal[0] & 0x1f {
		case 7:
			sps = nal
		case 8:
			pps = nal
		case 1, 5:
			picture = true
		}
	}
	if sps != nil && pps != nil && (v.d.codec == nil || !bytes.Equal(sps, v.sps) || !bytes.Equal(pps, v.pps)) {
		w, h, ok := spsSize(sps)
		if !ok {
			w, h = ndkFallbackW, ndkFallbackH
		}
		s := append(append([]byte{}, annexBStart...), sps...)
		p := append(append([]byte{}, annexBStart...), pps...)
		if rc := C.mdec_params(v.d, (*C.uint8_t)(unsafe.Pointer(&s[0])), C.size_t(len(s)), (*C.uint8_t)(unsafe.Pointer(&p[0])), C.size_t(len(p)), C.int(w), C.int(h)); rc != 0 {
			return nil, fmt.Errorf("h264dec: parameter sets refused (%d)", int(rc))
		}
		v.sps, v.pps, v.dry = append([]byte{}, sps...), append([]byte{}, pps...), 0
	}
	if !picture {
		return nil, nil
	}
	if v.d.codec == nil {
		return nil, ErrNoParameterSets
	}
	if rc := C.mdec_decode(v.d, (*C.uint8_t)(unsafe.Pointer(&au[0])), C.size_t(len(au))); rc != 0 {
		return nil, fmt.Errorf("h264dec: decode failed (%d)", int(rc))
	}
	if v.d.out_len == 0 {
		if v.dry++; v.dry >= ndkDryUnits {
			v.dry = 0
			return nil, errors.New("h264dec: the decoder made no picture")
		}
		return nil, nil
	}
	v.dry = 0
	return yuvToRGBA(unsafe.Slice((*byte)(unsafe.Pointer(v.d.out)), int(v.d.out_len)), yuvLayout{
		Image:  C.GoBytes(unsafe.Pointer(&v.d.image[0]), C.int(v.d.image_len)),
		Format: int(v.d.format), Width: int(v.d.width), Height: int(v.d.height),
		Stride: int(v.d.stride), SliceHeight: int(v.d.slice),
		CropLeft: int(v.d.crop_left), CropTop: int(v.d.crop_top), CropRight: int(v.d.crop_right), CropBottom: int(v.d.crop_bottom),
		Cropped: v.d.cropped != 0,
	})
}

func (v *ndkDecoder) Close() {
	if v.d != nil {
		C.mdec_free(v.d)
		v.d = nil
	}
}
