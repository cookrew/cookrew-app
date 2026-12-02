//go:build js

package main

import "github.com/cookrew/cookrew-app/native/app"

// A browser page has no crash folder: the console's errors are its browser's.
func crashRecover()                  {}
func crashDisarm()                   {}
func crashStopping()                 {}
func onCrashFound(func())            {}
func crashReports() app.CrashReports { return nil }
