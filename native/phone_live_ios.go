//go:build ios

package main

import "github.com/cookrew/cookrew-app/native/app"

// An iPhone suspends an app out of sight: nothing to keep.
func newPhoneLive(*mobileNotes) app.PhoneLive { return nil }
