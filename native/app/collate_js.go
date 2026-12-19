//go:build js

package app

import (
	"sync"
	"syscall/js"
)

// In the browser, localeCompare is the page's own: Intl.Collator is the ICU
// the React console sorted with, so the js build carries no collation tables.

var collators = sync.OnceValues(func() (base, full js.Value) {
	ctor := js.Global().Get("Intl").Get("Collator")
	opts := js.Global().Get("Object").New()
	opts.Set("numeric", true)
	opts.Set("sensitivity", "base")
	return ctor.New(js.Undefined(), opts), ctor.New()
})

func jsCompare(c js.Value, a, b string) int {
	n := c.Call("compare", a, b).Int()
	switch {
	case n < 0:
		return -1
	case n > 0:
		return 1
	}
	return 0
}

// localeCompareBase is a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }).
func localeCompareBase(a, b string) int {
	base, _ := collators()
	return jsCompare(base, a, b)
}

// localeCompare is a.localeCompare(b).
func localeCompare(a, b string) int {
	_, full := collators()
	return jsCompare(full, a, b)
}

// localeCompareShare is localeCompare: ICU already weighs pictographs in its own order.
func localeCompareShare(a, b string) int { return localeCompare(a, b) }
