//go:build !js

package main

import (
	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/cookrew/cookrew-app/native/deskclip"
)

// The daemon's clipboard on Windows (core/shell · Clipboard, W3): there is no
// pbcopy or pbpaste there, so its electron asks the app ($shell:clipboard),
// which has the system's (deskclip). A Mac's daemon reads its own and never asks.
var _ shell.Clipboard = (*nShell)(nil)

func (n *nShell) ClipboardText() (string, error)     { return deskclip.Text() }
func (n *nShell) SetClipboardText(text string) error { return deskclip.SetText(text) }
