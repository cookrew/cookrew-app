package h264dec

import (
	"encoding/binary"
	"fmt"
	"image"
)

// A DECODER'S PICTURE IN ITS OWN BUFFER (Android's MediaCodec, read as bytes).
// Where the three planes are is told in one of two ways:
//
//   - the output format's "image-data" (a MediaImage2: each plane's offset and
//     its step per column and per row), which says it for any layout;
//   - else its colour format number with a stride and a slice height: luma
//     rows `stride` apart, chroma after `sliceHeight` rows, as two planes
//     (planar) or as one of U,V pairs (semi-planar).
//
// The picture is the crop inside it. The Mac encodes BT.709 in video range
// (shell/h264_darwin.go).

// Android's colour formats (MediaCodecInfo.CodecCapabilities).
const (
	yuvPlanar           = 19         // COLOR_FormatYUV420Planar
	yuvPackedPlanar     = 20         // COLOR_FormatYUV420PackedPlanar
	yuvSemiPlanar       = 21         // COLOR_FormatYUV420SemiPlanar
	yuvPackedSemiPlanar = 39         // COLOR_FormatYUV420PackedSemiPlanar
	yuvTISemiPlanar     = 0x7F000100 // COLOR_TI_FormatYUV420PackedSemiPlanar
	yuvQcomSemiPlanar   = 0x7FA30C00 // COLOR_QCOM_FormatYUV420SemiPlanar
	yuvQcomSemiPlanar32 = 0x7FA30C04 // COLOR_QCOM_FormatYUV420SemiPlanar32m
)

// yuvMaxSide bounds a picture: a 3x phone's whole screen is 2796 tall.
const yuvMaxSide = 8192

// mediaImage2Size is sizeof(MediaImage2) (media/hardware/VideoAPI.h): six
// words, then four planes of five.
const (
	mediaImage2Size = 6*4 + 4*5*4
	mediaImageYUV   = 1 // MEDIA_IMAGE_TYPE_YUV
)

// yuvPlane is where one plane's samples are: the first one's offset, the step
// to the next column and row of the plane, and how many pixels a sample spans.
type yuvPlane struct {
	Offset, ColInc, RowInc int
	HSub, VSub             int
}

// yuvLayout is how a buffer holds its picture. Image, when given, is the
// format's "image-data". Otherwise Format with Stride and SliceHeight (0: the
// width and the height). A crop of no size is the whole picture.
type yuvLayout struct {
	Image                                    []byte
	Format                                   int
	Width, Height                            int
	Stride, SliceHeight                      int
	CropLeft, CropTop, CropRight, CropBottom int // inclusive, as Android says them
	Cropped                                  bool
}

// planes is the layout's three planes and the size of the frame they hold.
func (l yuvLayout) planes() (p [3]yuvPlane, w, h int, err error) {
	if len(l.Image) >= mediaImage2Size {
		word := func(i int) int { return int(int32(binary.LittleEndian.Uint32(l.Image[i*4:]))) }
		if word(0) == mediaImageYUV && word(1) == 3 && word(4) == 8 && word(5) == 8 {
			for i := range p {
				at := 6 + i*5
				p[i] = yuvPlane{Offset: word(at), ColInc: word(at + 1), RowInc: word(at + 2), HSub: word(at + 3), VSub: word(at + 4)}
			}
			return p, word(2), word(3), nil
		}
	}
	stride, slice := l.Stride, l.SliceHeight
	if stride <= 0 {
		stride = l.Width
	}
	if slice <= 0 {
		slice = l.Height
	}
	if stride < l.Width || slice < l.Height {
		return p, 0, 0, fmt.Errorf("h264dec: rows of %dx%d cannot hold a %dx%d picture", stride, slice, l.Width, l.Height)
	}
	chroma := stride * slice
	p[0] = yuvPlane{Offset: 0, ColInc: 1, RowInc: stride, HSub: 1, VSub: 1}
	switch l.Format {
	case yuvPlanar, yuvPackedPlanar:
		cstride := (stride + 1) / 2
		p[1] = yuvPlane{Offset: chroma, ColInc: 1, RowInc: cstride, HSub: 2, VSub: 2}
		p[2] = yuvPlane{Offset: chroma + cstride*((slice+1)/2), ColInc: 1, RowInc: cstride, HSub: 2, VSub: 2}
	case yuvSemiPlanar, yuvPackedSemiPlanar, yuvTISemiPlanar, yuvQcomSemiPlanar, yuvQcomSemiPlanar32:
		p[1] = yuvPlane{Offset: chroma, ColInc: 2, RowInc: stride, HSub: 2, VSub: 2}
		p[2] = yuvPlane{Offset: chroma + 1, ColInc: 2, RowInc: stride, HSub: 2, VSub: 2}
	default:
		return p, 0, 0, fmt.Errorf("h264dec: colour format %#x is not known", l.Format)
	}
	return p, l.Width, l.Height, nil
}

func clamp8(v int32) uint8 {
	if v < 0 {
		return 0
	}
	if v > 255 {
		return 255
	}
	return uint8(v)
}

// yuvToRGBA makes the picture a buffer holds; an error for a layout it does
// not know or a buffer too short for what the layout says.
func yuvToRGBA(buf []byte, l yuvLayout) (*image.RGBA, error) {
	planes, fw, fh, err := l.planes()
	if err != nil {
		return nil, err
	}
	x0, y0, w, h := 0, 0, fw, fh
	if l.Cropped {
		cw, ch := l.CropRight-l.CropLeft+1, l.CropBottom-l.CropTop+1
		if l.CropLeft >= 0 && l.CropTop >= 0 && cw > 0 && ch > 0 && l.CropLeft+cw <= fw && l.CropTop+ch <= fh {
			x0, y0, w, h = l.CropLeft, l.CropTop, cw, ch
		}
	}
	if w <= 0 || h <= 0 || w > yuvMaxSide || h > yuvMaxSide {
		return nil, fmt.Errorf("h264dec: a %dx%d picture is not one", w, h)
	}
	// Every sample read lies between a plane's first and last of the picture: both are checked once.
	for _, p := range planes {
		if p.HSub <= 0 || p.VSub <= 0 || p.HSub > 2 || p.VSub > 2 {
			return nil, fmt.Errorf("h264dec: a plane sampled %dx%d is not known", p.HSub, p.VSub)
		}
		for _, corner := range [4][2]int{{x0, y0}, {x0 + w - 1, y0}, {x0, y0 + h - 1}, {x0 + w - 1, y0 + h - 1}} {
			at := p.Offset + (corner[1]/p.VSub)*p.RowInc + (corner[0]/p.HSub)*p.ColInc
			if at < 0 || at >= len(buf) {
				return nil, fmt.Errorf("h264dec: the buffer holds %d bytes, the picture reads byte %d", len(buf), at)
			}
		}
	}
	py, pu, pv := planes[0], planes[1], planes[2]
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		yRow := py.Offset + ((y0+y)/py.VSub)*py.RowInc
		uRow := pu.Offset + ((y0+y)/pu.VSub)*pu.RowInc
		vRow := pv.Offset + ((y0+y)/pv.VSub)*pv.RowInc
		out := img.Pix[y*img.Stride : y*img.Stride+w*4]
		for x := 0; x < w; x++ {
			fx := x0 + x
			cb := int32(buf[uRow+(fx/pu.HSub)*pu.ColInc]) - 128
			cr := int32(buf[vRow+(fx/pv.HSub)*pv.ColInc]) - 128
			// BT.709, video range, in 16.16.
			luma := (int32(buf[yRow+(fx/py.HSub)*py.ColInc]) - 16) * 76309
			out[x*4] = clamp8((luma + 117489*cr + 32768) >> 16)
			out[x*4+1] = clamp8((luma - 13975*cb - 34925*cr + 32768) >> 16)
			out[x*4+2] = clamp8((luma + 138438*cb + 32768) >> 16)
			out[x*4+3] = 255
		}
	}
	return img, nil
}
