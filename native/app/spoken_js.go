//go:build js

package app

import (
	"bytes"
	"errors"
	"syscall/js"
	"unsafe"

	"github.com/egoist/mygo/audio"
)

// decodeSpoken is a spoken reply's audio, decoded by the browser
// (decodeAudioData), which reads AAC/MP4 natively: the module carries no AAC
// or MP4 decoder. WAV still goes through mygo's own reader. It blocks on the
// browser's promise, so call it off the event loop (readAloud's goroutine).
func decodeSpoken(b []byte) (*audio.Sound, error) {
	if bytes.HasPrefix(b, []byte("RIFF")) {
		return audio.DecodeSound(b)
	}
	global := js.Global()
	ctor := global.Get("OfflineAudioContext")
	if !ctor.Truthy() {
		ctor = global.Get("webkitOfflineAudioContext")
	}
	if !ctor.Truthy() {
		return nil, errors.New("this browser cannot decode audio")
	}
	data := global.Get("Uint8Array").New(len(b))
	js.CopyBytesToJS(data, b)
	ctx := ctor.New(2, 1, 44100)

	type result struct {
		buf js.Value
		err error
	}
	out := make(chan result, 1)
	var ok, fail js.Func
	ok = js.FuncOf(func(_ js.Value, args []js.Value) any {
		out <- result{buf: args[0]}
		return nil
	})
	fail = js.FuncOf(func(_ js.Value, args []js.Value) any {
		msg := "the audio could not be decoded"
		if len(args) > 0 && args[0].Truthy() && args[0].Get("message").Truthy() {
			msg = args[0].Get("message").String()
		}
		out <- result{err: errors.New(msg)}
		return nil
	})
	ctx.Call("decodeAudioData", data.Get("buffer")).Call("then", ok, fail)
	r := <-out
	ok.Release()
	fail.Release()
	if r.err != nil {
		return nil, r.err
	}

	channels := min(r.buf.Get("numberOfChannels").Int(), 2)
	frames := r.buf.Get("length").Int()
	rate := r.buf.Get("sampleRate").Int()
	if channels < 1 || frames < 1 || rate <= 0 {
		return nil, errors.New("the audio is empty")
	}
	samples := make([]float32, frames*channels)
	plane := make([]float32, frames)
	for c := 0; c < channels; c++ {
		f32 := r.buf.Call("getChannelData", c)
		u8 := global.Get("Uint8Array").New(f32.Get("buffer"), f32.Get("byteOffset"), f32.Get("byteLength"))
		js.CopyBytesToGo(unsafe.Slice((*byte)(unsafe.Pointer(&plane[0])), frames*4), u8)
		for i, v := range plane {
			samples[i*channels+c] = v
		}
	}
	return audio.NewSound(rate, channels, samples), nil
}
