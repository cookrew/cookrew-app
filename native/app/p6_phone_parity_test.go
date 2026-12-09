package app

import (
	"image"
	"testing"
)

// TestP6PhoneParity is the app on a phone, whole (zoom/ZoomView.tsx narrow,
// MobileBrowserFrame.tsx, Header.tsx narrow), against parity/ref/p6-phone-*.png,
// shot at 390×844 by native/parity/ref-p6.mjs; each also checks the header's
// own band (Header.tsx at a phone's width), where the whole would dilute it.
func TestP6PhoneParity(t *testing.T) {
	phone := image.Rect(0, 0, 390, 844)
	t.Run("phone-devices", func(t *testing.T) {
		s, settle := p6Store(t, StopDevices)
		p6Draw(t, s, settle, "phone-devices", 390, 844, phone, 4.5, 0.06)
		p6Band(t, "phone-devices", image.Rect(0, 0, 390, 49))
	})
	t.Run("phone-workspaces", func(t *testing.T) {
		s, settle := p6Store(t, StopWorkspaces)
		p6Draw(t, s, settle, "phone-workspaces", 390, 844, phone, 4.5, 0.06)
		p6Band(t, "phone-workspaces", image.Rect(0, 0, 390, 49))
	})
	t.Run("phone-crew", func(t *testing.T) {
		s, settle := p6Store(t, StopAgents)
		p6Draw(t, s, settle, "phone-crew", 390, 844, phone, 4.5, 0.06)
		p6Band(t, "phone-crew", image.Rect(0, 0, 390, 49))
	})
	t.Run("phone-items", func(t *testing.T) {
		s, settle := p6Store(t, StopArtifacts)
		p6Draw(t, s, settle, "phone-items", 390, 844, phone, 4.5, 0.06)
		p6Band(t, "phone-items", image.Rect(0, 0, 390, 49))
	})
	// An agent in full on a phone (FullView.tsx, full-views.css @media 700): the chat across the
	// sheet, the head naming it, the pager's pill without arrows, the prompt's chip and mic.
	t.Run("phone-full", func(t *testing.T) {
		s, settle := p6Store(t, StopAgents)
		s.openFull("rr-reviewer")
		s.pr.ear.asked, s.pr.ear.avail = true, true // the reference's phone has an ear: the prompt draws the mic
		p6Draw(t, s, settle, "phone-full", 390, 844, phone, 4.5, 0.06)
		p6Band(t, "phone-full", image.Rect(8, 58, 382, 110)) // the sheet's head: face, name, state, tools
	})
	t.Run("phone-full-arts", func(t *testing.T) {
		s, settle := p6Store(t, StopAgents)
		s.openFull("rr-checker")
		s.pr.ear.asked, s.pr.ear.avail = true, true
		p6Draw(t, s, settle, "phone-full-arts", 390, 844, phone, 4.5, 0.06)
		p6Band(t, "phone-full-arts", image.Rect(8, 630, 382, 745)) // the artifacts row: three compact cards
	})
	// MobileBrowserFrame on a phone: the page in full, the frame on its unavailable surface.
	t.Run("phone-frame", func(t *testing.T) {
		s, settle := p6Store(t, StopArtifacts)
		s.noCast = true
		s.closeCast()
		s.openItem("rr-browser")
		p6Draw(t, s, settle, "phone-frame", 390, 844, phone, 4.5, 0.06)
		p6Band(t, "phone-frame", image.Rect(0, 0, 390, 51)) // the bar is 51 with the page in full
	})
}
