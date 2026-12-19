//go:build !js

package app

import (
	"sync"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

// The renderer's localeCompare, as x/text's tables weigh it. The js build
// asks the browser's own ICU instead (collate_js.go), which keeps
// x/text/collate's tables (~0.7 MiB brotli) out of the console's first load.

var (
	collateMu sync.Mutex
	// byBase is localeCompare(…, { numeric: true, sensitivity: 'base' }); byFull is localeCompare's default.
	byBase = collate.New(language.Und, collate.Numeric, collate.Loose)
	byFull = collate.New(language.Und)
)

// localeCompareBase is a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }).
func localeCompareBase(a, b string) int {
	collateMu.Lock()
	defer collateMu.Unlock()
	return byBase.CompareString(a, b)
}

// localeCompare is a.localeCompare(b).
func localeCompare(a, b string) int {
	collateMu.Lock()
	defer collateMu.Unlock()
	return byFull.CompareString(a, b)
}

// localeCompareShare is localeCompare for sandbox names, pictographs weighed
// in ICU's order (collateKeyed).
func localeCompareShare(a, b string) int {
	return localeCompare(collateKeyed(a), collateKeyed(b))
}
