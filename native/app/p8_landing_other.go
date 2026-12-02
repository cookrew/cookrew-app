//go:build !(js && wasm)

package app

// watchLanding: off a page there is no worker to say where a press goes.
func (a *ConsoleApp) watchLanding() {}
