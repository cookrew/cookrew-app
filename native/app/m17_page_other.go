//go:build !js

package app

// m17PageVisible is the page's own visibility (page-in-view.ts): a desktop
// window says its focus through SetWindowFocused instead.
func m17PageVisible() bool { return true }
