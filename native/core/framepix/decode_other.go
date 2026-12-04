//go:build !darwin || !cgo

package framepix

import (
	"bytes"
	"errors"
	"image"
	"image/draw"
	_ "image/jpeg"
	_ "image/png"
)

// decodeInto is Go's own decoder, drawn into buf (w×h×4, RGBA).
func decodeInto(raw []byte, buf []byte, w, h int) error {
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return err
	}
	if src.Bounds().Dx() != w || src.Bounds().Dy() != h {
		return errors.New("framepix: the frame is not the size its header says")
	}
	dst := &image.RGBA{Pix: buf, Stride: w * 4, Rect: image.Rect(0, 0, w, h)}
	draw.Draw(dst, dst.Rect, src, src.Bounds().Min, draw.Src)
	return nil
}
