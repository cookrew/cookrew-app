//go:build darwin && !ios && cgo

package shell

import (
	"bytes"
	"image"
	"image/jpeg"
	"os"
	"sort"
	"syscall"
	"testing"
	"time"
)

func cpuNow() time.Duration {
	var ru syscall.Rusage
	syscall.Getrusage(syscall.RUSAGE_SELF, &ru)
	return time.Duration(ru.Utime.Nano() + ru.Stime.Nano())
}

func p50(v []float64) float64 {
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	return s[len(s)/2]
}

// The numbers for native/REMOTE-H264.md: a Retina desktop scrolled 24 px a
// frame for 60 frames, as the desk card sends it to a phone. Before: each
// frame a JPEG fitted to 1920 at q70 (what every 0.8 viewer got). After: the
// source fitted to 2560 at q90 and encoded as H.264 on the app's
// VideoToolbox at the 4 Mbps aim. COOKREW_H264_REPORT=1 to run.
func TestH264Report(t *testing.T) {
	if os.Getenv("COOKREW_H264_REPORT") == "" {
		t.Skip("COOKREW_H264_REPORT=1 to measure")
	}
	src, err := jpeg.Decode(bytes.NewReader(retinaDesk(t)))
	if err != nil {
		t.Fatal(err)
	}
	full := src.Bounds()
	const frames, step = 60, 24
	tall := image.NewRGBA(image.Rect(0, 0, full.Dx(), full.Dy()+frames*step))
	for y := 0; y < tall.Bounds().Dy(); y++ {
		for x := 0; x < full.Dx(); x++ {
			tall.Set(x, y, src.At(x, y%full.Dy()))
		}
	}
	scenario := os.Getenv("COOKREW_H264_REPORT")
	shots := make([][]byte, frames)
	for i := range shots {
		var buf bytes.Buffer
		if scenario == "typing" {
			// A caret moving along a line, a glyph a frame: the rest of the screen stands still.
			still := image.NewRGBA(full)
			for y := 0; y < full.Dy(); y++ {
				for x := 0; x < full.Dx(); x++ {
					still.Set(x, y, src.At(x, y))
				}
			}
			for g := 0; g <= i; g++ {
				for y := 400; y < 428; y++ {
					for x := 200 + g*18; x < 212+g*18; x++ {
						still.Set(x, y, image.Black.C)
					}
				}
			}
			jpeg.Encode(&buf, still, &jpeg.Options{Quality: 92})
		} else {
			jpeg.Encode(&buf, tall.SubImage(image.Rect(0, i*step, full.Dx(), i*step+full.Dy())), &jpeg.Options{Quality: 92})
		}
		shots[i] = buf.Bytes()
	}
	t.Logf("scenario %q, source %dx%d", scenario, full.Dx(), full.Dy())

	measure := func(name string, run func(i int) int) {
		var sizes, ms []float64
		total := 0
		cpu0, wall0 := cpuNow(), time.Now()
		for i := range shots {
			st := time.Now()
			n := run(i)
			ms = append(ms, float64(time.Since(st).Microseconds())/1000)
			sizes = append(sizes, float64(n))
			total += n
		}
		wall, cpu := time.Since(wall0), cpuNow()-cpu0
		t.Logf("%-34s bytes/frame p50 %7.0f  mean %7.0f | ms/frame p50 %5.1f | cpu/frame %5.1f ms | %5.1f Mbit/s at 30 fps",
			name, p50(sizes), float64(total)/frames, p50(ms), float64(cpu.Microseconds())/1000/frames, float64(total)*8*30/frames/1e6)
		_ = wall
	}
	measure("JPEG q70 1920 (before)", func(i int) int {
		out, _, _, err := fitJPEG(shots[i], Fit{MaxSide: 1920, Quality: 70})
		if err != nil {
			t.Fatal(err)
		}
		return len(out)
	})
	fitted := make([][]byte, frames)
	var fw, fh int
	for i := range shots {
		fitted[i], fw, fh, _ = fitJPEG(shots[i], Fit{MaxSide: 2560, Quality: 90})
	}
	enc, err := newH264("main", 4_000_000, 30)
	if err != nil {
		t.Fatal(err)
	}
	defer enc.Close()
	measure("H.264 2560 q90 source, 4 Mbps (after)", func(i int) int {
		au, _, err := enc.Encode(fitted[i], i == 0, int64(i)*33_333, even(fw), even(fh), nil)
		if err != nil {
			t.Fatal(err)
		}
		return len(au)
	})
	t.Logf("hardware encoder: %v, canvas %dx%d", enc.Hardware(), even(fw), even(fh))
}
