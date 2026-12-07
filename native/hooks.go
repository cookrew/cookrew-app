//go:build !js

package main

// hook is one of sandboxHooks' two ways in from outside.
type hook int

const (
	hookShot  hook = iota // write what the window shows to shots/<n>.png
	hookDrive             // run drive.txt
)
