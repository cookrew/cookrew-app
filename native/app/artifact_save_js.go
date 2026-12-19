//go:build js && wasm

package app

import (
	"errors"
	"path/filepath"
	"syscall/js"
)

// saveDownload is the console's Save: the bytes as a Blob, handed to the
// browser's own downloader through <a download> (OPEN-IN-BROWSER.md · A). A
// download is never run: the browser keeps it in its Downloads, whatever its
// type, so no scheme or extension check is needed here. A same-origin blob:
// with `download` is saved, not navigated to, whatever its type says.
func saveDownload(name, mime string, data []byte) error {
	doc := js.Global().Get("document")
	if !doc.Truthy() {
		return errors.New("no document")
	}
	arr := js.Global().Get("Uint8Array").New(len(data))
	js.CopyBytesToJS(arr, data)
	blob := js.Global().Get("Blob").New([]any{arr}, map[string]any{"type": downloadMime(mime)})
	urls := js.Global().Get("URL")
	href := urls.Call("createObjectURL", blob)
	a := doc.Call("createElement", "a")
	a.Set("href", href)
	a.Set("download", filepath.Base(name))
	a.Set("rel", "noopener")
	doc.Get("body").Call("appendChild", a)
	a.Call("click")
	a.Call("remove")
	// The download has its own reference once started; free ours a moment later.
	var free js.Func
	free = js.FuncOf(func(js.Value, []js.Value) any {
		urls.Call("revokeObjectURL", href)
		free.Release()
		return nil
	})
	js.Global().Call("setTimeout", free, 30_000)
	return nil
}
