//go:build !js

package app

// m17PageVisible is the page's own visibility (page-in-view.ts): a desktop
// window says its focus through SetWindowFocused instead.
func m17PageVisible() bool { return true }

// m17ClearShownNotifications takes down this page's notifications: the
// console's only (the desktop's daemon clears its own when the window is in front).
func m17ClearShownNotifications() {}
