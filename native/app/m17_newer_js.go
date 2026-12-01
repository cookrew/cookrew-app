//go:build js && wasm

package app

import (
	"errors"
	"syscall/js"
)

// m17Await is console_js.go · await, for this package: a JS promise and its value.
func m17Await(v js.Value) (js.Value, error) {
	if v.Type() != js.TypeObject || v.Get("then").Type() != js.TypeFunction {
		return v, nil
	}
	done := make(chan [2]any, 1)
	ok := js.FuncOf(func(js.Value, []js.Value) any { done <- [2]any{"value", nil}; return nil })
	fail := js.FuncOf(func(_ js.Value, args []js.Value) any {
		var err error = errors.New("promise rejected")
		if len(args) > 0 {
			err = errors.New(args[0].String())
		}
		done <- [2]any{"error", err}
		return nil
	})
	v.Call("then", ok, fail)
	got := <-done
	ok.Release()
	fail.Release()
	if got[0] == "error" {
		return js.Undefined(), got[1].(error)
	}
	return v, nil
}

// M17: the page's own build and the host's, read off the page itself
// (console-version.ts · browserVersionWatch).

// m17NewerSource says whether this page can ask at all (a browser owns the link).
func m17NewerSource() (struct{}, bool) { return struct{}{}, true }

// m17OwnBuild is the build this page was loaded from: the meta the host writes.
func m17OwnBuild() string {
	doc := js.Global().Get("document")
	if doc.IsUndefined() || doc.IsNull() {
		return ""
	}
	meta := doc.Call("querySelector", `meta[name="cookrew-build"]`)
	if meta.IsNull() || meta.IsUndefined() {
		// The wasm build's own shell may publish it instead.
		if v := js.Global().Get("cookrewBuild"); v.Type() == js.TypeString {
			return v.String()
		}
		return ""
	}
	b := meta.Call("getAttribute", "content")
	if b.Type() != js.TypeString {
		return ""
	}
	return b.String()
}

// m17ServedBuild is /version.json's build, or "" when the host says nothing.
func m17ServedBuild() string {
	answer, err := m17Await(js.Global().Call("fetch", "/version.json", map[string]any{"cache": "no-store"}))
	if err != nil {
		return ""
	}
	if !answer.Get("ok").Truthy() {
		return ""
	}
	body, err := m17Await(answer.Call("json"))
	if err != nil {
		return ""
	}
	b := body.Get("build")
	if b.Type() != js.TypeString {
		return ""
	}
	return b.String()
}

// m17ReloadPage loads the page again, as the button does.
func m17ReloadPage() {
	js.Global().Get("location").Call("reload")
}
