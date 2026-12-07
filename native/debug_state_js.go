//go:build js

package main

import (
	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
)

// startDebug: a page in a browser serves nothing (debug_state.go is the desktop's).
func startDebug(func() *mygo.Window, *app.Store) {}
