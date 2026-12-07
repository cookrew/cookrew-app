//go:build js && wasm

package app

import "syscall/js"

// The console page's side of the HITL box: whether anyone is looking
// (page-in-view.ts), and the desktop's rule "the window in front clears the
// notifications" on a page: shown, its origin's notifications come down.

// m17PageVisible is pageInView: the page shown and in focus.
func m17PageVisible() bool {
	doc := js.Global().Get("document")
	if doc.Type() != js.TypeObject {
		return true
	}
	if v := doc.Get("visibilityState"); v.Type() == js.TypeString && v.String() != "visible" {
		return false
	}
	if has := doc.Get("hasFocus"); has.Type() == js.TypeFunction {
		return doc.Call("hasFocus").Truthy()
	}
	return true
}

// m17ClearShownNotifications closes every notification this origin's worker
// shows: navigator.serviceWorker.ready → getNotifications() → close each.
func m17ClearShownNotifications() {
	workers := js.Global().Get("navigator").Get("serviceWorker")
	if workers.Type() != js.TypeObject {
		return
	}
	ready := workers.Get("ready")
	if ready.Type() != js.TypeObject {
		return
	}
	var gotList, gotReg, failed js.Func
	release := func() {
		gotList.Release()
		gotReg.Release()
		failed.Release()
	}
	failed = js.FuncOf(func(js.Value, []js.Value) any {
		release()
		return nil
	})
	gotList = js.FuncOf(func(_ js.Value, args []js.Value) any {
		defer release()
		if len(args) == 0 || args[0].Type() != js.TypeObject {
			return nil
		}
		list := args[0]
		for i := 0; i < list.Length(); i++ {
			if n := list.Index(i); n.Get("close").Type() == js.TypeFunction {
				n.Call("close")
			}
		}
		return nil
	})
	gotReg = js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) == 0 || args[0].Get("getNotifications").Type() != js.TypeFunction {
			release()
			return nil
		}
		args[0].Call("getNotifications").Call("then", gotList, failed)
		return nil
	})
	ready.Call("then", gotReg, failed)
}

// The page shown or brought to the front clears them, as it does at start when shown.
func init() {
	win := js.Global()
	doc := win.Get("document")
	if doc.Type() != js.TypeObject {
		return
	}
	shown := js.FuncOf(func(js.Value, []js.Value) any {
		if v := doc.Get("visibilityState"); v.Type() != js.TypeString || v.String() == "visible" {
			m17ClearShownNotifications()
		}
		return nil
	})
	// Back in front, the page's streams start over (remote-api.ts · revive): a
	// phone put away kept a link that heard nothing and never said so.
	back := js.FuncOf(func(js.Value, []js.Value) any {
		if v := doc.Get("visibilityState"); v.Type() == js.TypeString && v.String() == "visible" {
			pageRevive()
		}
		return nil
	})
	doc.Call("addEventListener", "visibilitychange", shown)
	doc.Call("addEventListener", "visibilitychange", back)
	win.Call("addEventListener", "pageshow", back)
	win.Call("addEventListener", "focus", shown)
	shown.Invoke()
}
