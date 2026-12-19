//go:build js

package main

import (
	"context"
	"syscall/js"

	"github.com/cookrew/cookrew-app/native/app"
)

// THE PAPERCLIP ON A BROWSER'S PAGE (AttachButton.tsx · <input type="file" multiple>). MyGo's web
// backend has no open dialog, and a path the page could name means nothing on the agents' machine:
// the browser's own picker is asked, and the files it gives are read as bytes, which the store
// saves on the agents' machine as it does a phone's picks (Store.PickToSend).

func init() { pagePickFiles = pickBrowserFiles }

// pickBrowserFiles opens the browser's file picker and answers the files chosen, nil when it was
// closed without any. The press that asked is still the page's own user gesture (a browser opens a
// picker only within one), so this runs straight from it.
func pickBrowserFiles(ctx context.Context) ([]app.PickedFile, error) {
	doc := js.Global().Get("document")
	in := doc.Call("createElement", "input")
	in.Set("type", "file")
	in.Set("multiple", true)
	in.Get("style").Set("display", "none")
	doc.Get("body").Call("appendChild", in)
	defer in.Call("remove")
	chosen := make(chan js.Value, 1)
	change := js.FuncOf(func(js.Value, []js.Value) any {
		select {
		case chosen <- in.Get("files"):
		default:
		}
		return nil
	})
	closed := js.FuncOf(func(js.Value, []js.Value) any {
		select {
		case chosen <- js.Null():
		default:
		}
		return nil
	})
	defer change.Release()
	defer closed.Release()
	in.Call("addEventListener", "change", change)
	in.Call("addEventListener", "cancel", closed)
	in.Call("click")
	var files js.Value
	select {
	case files = <-chosen:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if !files.Truthy() {
		return nil, nil
	}
	out := make([]app.PickedFile, 0, files.Length())
	for i := 0; i < files.Length(); i++ {
		f := files.Index(i)
		buf, err := await(f.Call("arrayBuffer"))
		if err != nil {
			return out, err
		}
		name := f.Get("name").String()
		if name == "" {
			name = "file"
		}
		out = append(out, app.PickedFile{Name: name, Data: bytesOf(buf)})
	}
	return out, nil
}
