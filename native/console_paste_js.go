//go:build js

package main

import (
	"context"
	"strings"
	"sync"
	"syscall/js"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
)

// A paste's pictures, as the page sees them (app/paste_pictures.go). MyGo's own paste handler, on
// its text input, keeps only the paste's text; a screenshot rides the event as a File. The window
// hears the paste first (capture), keeps its pictures, and the app takes them when it handles the
// paste: read then, off the event, as the browser reads a File (arrayBuffer).

// pastedHeld is how long a paste's pictures wait for the app to ask: a paste nothing takes is let go.
const pastedHeld = 5 * time.Second

func init() {
	var (
		mu    sync.Mutex
		files []js.Value
		at    time.Time
	)
	opts := js.Global().Get("Object").New()
	opts.Set("capture", true)
	js.Global().Call("addEventListener", "paste", js.FuncOf(func(_ js.Value, a []js.Value) any {
		got := pastedPictureFiles(a)
		mu.Lock()
		files, at = got, time.Now()
		mu.Unlock()
		return nil
	}), opts)
	app.PastedPictures = func() func(context.Context) ([]app.PastedPicture, error) {
		mu.Lock()
		defer mu.Unlock()
		if len(files) == 0 || time.Since(at) > pastedHeld {
			files = nil
			return nil
		}
		taken := files
		files = nil
		return func(ctx context.Context) ([]app.PastedPicture, error) {
			var out []app.PastedPicture
			for _, f := range taken {
				if err := ctx.Err(); err != nil {
					return nil, err
				}
				buf, err := await(f.Call("arrayBuffer"))
				if err != nil {
					return nil, err
				}
				out = append(out, app.PastedPicture{Type: f.Get("type").String(), Data: bytesOf(buf)})
			}
			return out, nil
		}
	}
}

// pastedPictureFiles is the paste event's pictures: its items that are files of an image type.
func pastedPictureFiles(args []js.Value) (out []js.Value) {
	defer func() {
		if recover() != nil {
			out = nil
		}
	}()
	if len(args) == 0 {
		return nil
	}
	data := args[0].Get("clipboardData")
	if !data.Truthy() {
		return nil
	}
	items := data.Get("items")
	for i := 0; i < items.Length(); i++ {
		it := items.Index(i)
		if it.Get("kind").String() != "file" || !strings.HasPrefix(it.Get("type").String(), "image/") {
			continue
		}
		if f := it.Call("getAsFile"); f.Truthy() {
			out = append(out, f)
		}
	}
	return out
}
