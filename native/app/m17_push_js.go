//go:build js && wasm

package app

import "syscall/js"

// M17: this browser's side of push (console-push.ts · PushDeps' env, permission
// and subscription). A page without a worker or a PushManager says so, and the
// menu offers nothing to press.

type m17PushEnvState struct {
	notification  bool
	serviceWorker bool
	pushManager   bool
	ios           bool
	standalone    bool
	permission    string // granted | denied | default
	endpoint      string // this browser's subscription, "" for none
}

func m17PushJSString(v js.Value) string {
	if v.Type() != js.TypeString {
		return ""
	}
	return v.String()
}

// m17PushEnvNow reads the page's capabilities, its permission and its subscription.
func m17PushEnvNow() m17PushEnvState {
	win := js.Global()
	nav := win.Get("navigator")
	ua := m17PushJSString(nav.Get("userAgent"))
	points := 0
	if t := nav.Get("maxTouchPoints"); t.Type() == js.TypeNumber {
		points = t.Int()
	}
	standalone := false
	if v := nav.Get("standalone"); v.Type() == js.TypeBoolean {
		standalone = v.Truthy()
	}
	if mm := win.Get("matchMedia"); mm.Type() == js.TypeFunction {
		standalone = standalone || mm.Invoke(`(display-mode: standalone), (display-mode: fullscreen)`).Get("matches").Truthy()
	}
	notification := win.Get("Notification")
	env := m17PushEnvState{
		notification:  notification.Type() == js.TypeFunction,
		serviceWorker: nav.Get("serviceWorker").Type() == js.TypeObject,
		pushManager:   win.Get("PushManager").Type() == js.TypeFunction,
		ios:           m17IsIOS(ua, points),
		standalone:    standalone,
		permission:    "denied",
	}
	if env.notification {
		if p := m17PushJSString(notification.Get("permission")); p != "" {
			env.permission = p
		}
		// The prompt is taken only from the person's own press: asked here, on this
		// thread, from the press that opened the menu.
		if env.permission == "default" {
			permit := m17AwaitAny(notification.Call("requestPermission"))
			env.permission = permit[0]
			if env.permission == "" || env.permission == "undefined" {
				env.permission = "denied"
			}
		}
	}
	env.endpoint = m17PushSubscriptionEndpoint()
	return env
}

// m17AwaitAny hands a promise's value back as a JS string ("denied" for none).
func m17AwaitAny(v js.Value) []string {
	if v.Type() != js.TypeObject || v.Get("then").Type() != js.TypeFunction {
		return []string{""}
	}
	done := make(chan string, 1)
	cb := js.FuncOf(func(_ js.Value, args []js.Value) any {
		got := ""
		if len(args) > 0 {
			got = m17PushJSString(args[0])
		}
		done <- got
		return nil
	})
	v.Call("then", cb)
	got := <-done
	cb.Release()
	return []string{got}
}

// m17PushSubscriptionEndpoint is this browser's push subscription, "" for none.
func m17PushSubscriptionEndpoint() string {
	nav := js.Global().Get("navigator")
	workers := nav.Get("serviceWorker")
	if workers.Type() != js.TypeObject {
		return ""
	}
	ready := m17AwaitValue(workers.Get("ready"))
	if ready.Type() != js.TypeObject {
		return ""
	}
	manager := ready.Get("pushManager")
	if manager.Type() != js.TypeObject {
		return ""
	}
	held := m17AwaitValue(manager.Call("getSubscription"))
	if held.Type() != js.TypeObject {
		return ""
	}
	return m17PushJSString(held.Get("endpoint"))
}

// m17AwaitValue waits for a promise and gives its value (undefined on rejection).
func m17AwaitValue(v js.Value) js.Value {
	if v.Type() != js.TypeObject || v.Get("then").Type() != js.TypeFunction {
		return v
	}
	done := make(chan js.Value, 1)
	ok := js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) > 0 {
			done <- args[0]
		} else {
			done <- js.Undefined()
		}
		return nil
	})
	fail := js.FuncOf(func(js.Value, []js.Value) any { done <- js.Undefined(); return nil })
	v.Call("then", ok, fail)
	got := <-done
	ok.Release()
	fail.Release()
	return got
}

// m17PushSubscribe asks the browser for a subscription on the registry's key.
func m17PushSubscribe(key []byte) (string, map[string]string, error) {
	nav := js.Global().Get("navigator")
	workers := nav.Get("serviceWorker")
	if workers.Type() != js.TypeObject || len(key) == 0 {
		return "", nil, errPushNoBrowser
	}
	ready := m17AwaitValue(workers.Get("ready"))
	manager := ready.Get("pushManager")
	if manager.Type() != js.TypeObject {
		return "", nil, errPushNoBrowser
	}
	array := js.Global().Get("Uint8Array").New(len(key))
	js.CopyBytesToJS(array, key)
	held := m17AwaitValue(manager.Call("subscribe", map[string]any{"userVisibleOnly": true, "applicationServerKey": array}))
	if held.Type() != js.TypeObject {
		return "", nil, errPushNoBrowser
	}
	endpoint := m17PushJSString(held.Get("endpoint"))
	keys := map[string]string{}
	asJSON := m17AwaitValue(held.Call("toJSON"))
	if asJSON.Type() == js.TypeObject {
		as := asJSON.Get("keys")
		if as.Type() == js.TypeObject {
			for _, name := range []string{"p256dh", "auth"} {
				if s := m17PushJSString(as.Get(name)); s != "" {
					keys[name] = s
				}
			}
		}
	}
	return endpoint, keys, nil
}

// m17PushUnsubscribe lets this browser's subscription go.
func m17PushUnsubscribe() {
	nav := js.Global().Get("navigator")
	workers := nav.Get("serviceWorker")
	if workers.Type() != js.TypeObject {
		return
	}
	ready := m17AwaitValue(workers.Get("ready"))
	manager := ready.Get("pushManager")
	if manager.Type() != js.TypeObject {
		return
	}
	held := m17AwaitValue(manager.Call("getSubscription"))
	if held.Type() == js.TypeObject {
		held.Call("unsubscribe")
	}
}

// m17PushLabelNow is this browser named as a row names it.
func m17PushLabelNow() string {
	nav := js.Global().Get("navigator")
	points := 0
	if t := nav.Get("maxTouchPoints"); t.Type() == js.TypeNumber {
		points = t.Int()
	}
	return m17PushLabel(m17PushJSString(nav.Get("userAgent")), points)
}
