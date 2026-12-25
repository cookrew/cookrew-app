//go:build !js && !android && !ios

package main

import "github.com/egoist/mygo"

// cardKeep: a desktop keeps several cards' pages alive, each in its own session.
const cardKeep = nativeKeep

// cardFollows: on a desktop the card's Chrome follows where the person takes
// its web view (a link clicked), so both show the same page.
const cardFollows = true

// cardOptIn: a desktop shows its own cards in its web view without being asked (owner 12-07).
const cardOptIn = false

// cardFar: a desktop's own cards are on this machine, and their loopback pages are
// this machine's, loaded as they are. Only a page of another machine entered in this
// window is far (app.NativeCard.Reach).
const cardFar = false

// cardHost is the window a card's web view is made in: a session of its own per card.
func cardHost(w *mygo.Window) nativeHost { return mygoHost{w} }

// cardShows: a desktop's web view shows every page nativeURL lets through.
func cardShows(string) bool { return true }
