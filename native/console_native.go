//go:build !js && !android && !ios

package main

import "github.com/cookrew/cookrew-app/native/app"

// consoleShell: the desktop app is never the console.
func consoleShell() *app.ConsoleApp { return nil }
