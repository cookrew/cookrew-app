//go:build js && wasm

package app

import (
	"runtime"
	"syscall/js"
	"time"
)

// PageVitals is phone-beacon.ts · vitals as far as a MyGo page has them: the time, the
// viewport, its pinch and density — and, for the DOM's counts, the Go heap it lives in.
func PageVitals() map[string]any {
	win := js.Global()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	zoom := -1.0
	if vv := win.Get("visualViewport"); vv.Type() == js.TypeObject {
		zoom = float64(int(vv.Get("scale").Float()*100+0.5)) / 100
	}
	return map[string]any{
		"t": time.Now().UnixMilli(), "vw": win.Get("innerWidth").Int(), "vh": win.Get("innerHeight").Int(),
		"dpr": win.Get("devicePixelRatio").Float(), "zoom": zoom,
		"goHeapMB": m.HeapAlloc >> 20, "goSysMB": m.Sys >> 20, "goroutines": runtime.NumGoroutine(),
	}
}
