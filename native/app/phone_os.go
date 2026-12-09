package app

import "runtime"

// phoneOS is whether the app runs on a phone, where the system's Back is the app's to take.
// A variable, so a desk's tests can stand in for a phone.
var phoneOS = runtime.GOOS == "android" || runtime.GOOS == "ios"
