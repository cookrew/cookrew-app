package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png" // a pasted or dropped picture comes as PNG
	"math"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"

	"github.com/cookrew/cookrew-app/native/core/seal2"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/cookrew/cookrew-app/native/core/upright"
)

// WHAT THIS APP DOES WITH A FILE BEFORE IT GOES TO THE AGENTS' MACHINE: a photo
// is made smaller the way a chat app sends one, and what still does not fit is
// refused in the file's words, not the line's (a 62 MB picture once said
// "ownerlink: frame of 83465567 bytes is over the limit"). The desktop, the
// phone and the browser console all send through here; the picture's numbers have
// no other copy.
//
// Video is not compressed: this app has no encoder.

// imagePixels is 2048×2048's worth, more than an agent's eyes use.
const imagePixels = 2048 * 2048

// imageShortEdge: never narrower than this on its short side (or than it was).
const imageShortEdge = 1080

// imageKeepBytes and imagePixelSlack: a picture this small, of about imagePixels, goes untouched.
const (
	imageKeepBytes  = 1.5 * 1024 * 1024
	imagePixelSlack = 1.5
	imageJPEGQ      = 85
)

// maxAttachmentBytes is shared/attachment-limit.ts · MAX_ATTACHMENT_BYTES: what the Mac saves at most.
const maxAttachmentBytes = 100 * 1024 * 1024

// attachLimiter is a source whose road carries less than the Mac saves (source.Owner: one line).
type attachLimiter interface{ AttachLimit() int }

// attachLimit is how many bytes one attachment may be on pr's road.
func attachLimit(pr source.Prompting) int {
	if l, ok := pr.(attachLimiter); ok {
		return min(l.AttachLimit(), maxAttachmentBytes)
	}
	return maxAttachmentBytes
}

// attachWithin is how long saving one attachment of n bytes may take: a minute, and the time n
// bytes need on the slowest line that carries them (seal2.SlowestLine). Each file has its own:
// one minute for a whole give cut a picture a slow line was still carrying, and the second
// file of two.
func attachWithin(n int) time.Duration {
	return time.Minute + time.Duration(n)*time.Second/time.Duration(seal2.SlowestLine)
}

// saveAttachment is every attach of this app: the picture fitted (fitPicture), then refused
// here when it is still more than the road carries, else saved on the agents' machine within
// its time (attachWithin), past which the file's name says so, not the line's address.
func saveAttachment(ctx context.Context, pr source.Prompting, name string, data []byte) (string, error) {
	limit := attachLimit(pr)
	name, data = fitPicture(name, data, limit)
	if len(data) > limit {
		return "", fmt.Errorf("%s is %s; attachments from here stop at %s", name, megabytes(len(data)), megabytes(limit))
	}
	within := attachWithin(len(data))
	ctx, cancel := context.WithTimeout(ctx, within)
	defer cancel()
	path, err := pr.SaveAttachment(ctx, name, data)
	if err != nil && errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return "", fmt.Errorf("%s did not arrive in %d s", name, int(within/time.Second))
	}
	return path, err
}

// imagePlan is what to do with a picture: keep, or the size to draw it at as a JPEG.
type imagePlan struct {
	keep          bool
	width, height int
}

// planImage decides it: counted as an area, not a long edge, so a tall
// scrolling screenshot is not cut to a sliver; never scaled up.
func planImage(size, width, height, limit int) imagePlan {
	pixels := float64(width) * float64(height)
	if float64(size) <= math.Min(imageKeepBytes, float64(limit)) && pixels <= imagePixels*imagePixelSlack {
		return imagePlan{keep: true}
	}
	short := float64(min(width, height))
	byArea := math.Sqrt(imagePixels / pixels)
	scale := math.Min(1, math.Max(byArea, math.Min(1, imageShortEdge/short)))
	return imagePlan{width: max(1, int(float64(width)*scale)), height: max(1, int(float64(height)*scale))}
}

// fitPicture answers a JPEG, PNG or WebP picture made smaller by planImage, renamed .jpg; anything
// else, anything it cannot read, and a picture the JPEG would not make smaller go as they are.
func fitPicture(name string, data []byte, limit int) (string, []byte) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (format != "jpeg" && format != "png" && format != "webp") || cfg.Width <= 0 || cfg.Height <= 0 {
		return name, data
	}
	plan := planImage(len(data), cfg.Width, cfg.Height, limit)
	if plan.keep {
		return name, data
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return name, data
	}
	// A JPEG has no transparency: what was clear lands on white, as a page shows it.
	dst := image.NewRGBA(image.Rect(0, 0, plan.width, plan.height))
	draw.Draw(dst, dst.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.CatmullRom.Scale(dst, dst.Bounds(), img, img.Bounds(), draw.Over, nil)
	// The new JPEG carries no EXIF: a phone's photo is turned here, or the agent gets it on its side.
	if format == "jpeg" {
		dst = upright.Turn(dst, upright.Orientation(data))
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, dst, &jpeg.Options{Quality: imageJPEGQ}); err != nil {
		return name, data
	}
	// Compressing never makes a file worse.
	if buf.Len() >= len(data) && len(data) <= limit {
		return name, data
	}
	return asJPEGName(name), buf.Bytes()
}

// asJPEGName is name with its last extension swapped for .jpg.
func asJPEGName(name string) string {
	stem := strings.TrimSuffix(name, filepath.Ext(name))
	if stem == "" {
		stem = "file"
	}
	return stem + ".jpg"
}

// megabytes is attachment-limit.ts · megabytes: one decimal, so a file just over a limit never reads as it.
func megabytes(n int) string {
	return strconv.FormatFloat(math.Round(float64(n)/(1024*1024)*10)/10, 'f', -1, 64) + " MB"
}
