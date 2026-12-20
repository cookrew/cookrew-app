package app

import (
	"runtime"

	"github.com/egoist/mygo/ui"
)

// phoneOS is whether the app runs on a phone, where the system's Back is the app's to take.
// A variable, so a desk's tests can stand in for a phone.
var phoneOS = runtime.GOOS == "android" || runtime.GOOS == "ios"

// fingerFirst is whether the app is pressed by a finger: a phone, whose system
// reports no pointer kind (the preferences say a mouse's there), or a coarse pointer.
func fingerFirst(c *ui.Context) bool {
	return phoneOS || c.Preferences().Pointer == ui.PointerCoarse
}
