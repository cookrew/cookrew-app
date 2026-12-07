//go:build js

package main

import (
	"context"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
)

// nativePages: a browser has no system web view to give the console; its cards stay on the cast.
func nativePages(context.Context, func() *mygo.Window) app.NativePages { return nil }
