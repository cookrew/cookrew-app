// Package speech is a phone's own ear: the system's speech recognizer
// (Android's SpeechRecognizer, or its RecognizerIntent where no recognizer
// service is set; iOS's SFSpeechRecognizer fed by AVAudioEngine). It is a
// MyGo plugin (mygo-plugin.json) with its own Kotlin and Swift. What it hears
// it sends in the Mac's ear's shape (listen:event: partial, final, error), so
// the words land in the prompt's draft as the desk's dictation does, and go to
// the agent the way typed words do. Elsewhere it reports no ear.
package speech

import (
	"context"
	"encoding/json"
	"errors"
	"sync"

	"github.com/egoist/mygo"
)

const pluginID = "speech"

// Event is one of what the ear sends: a partial hearing, the final words, or an error.
type Event struct {
	Kind    string `json:"kind"`
	Text    string `json:"text,omitempty"`
	Message string `json:"message,omitempty"`
}

// Ear is the phone's recognizer. One hearing at a time: a new Start takes the events over.
type Ear struct {
	mu    sync.Mutex
	heard func(json.RawMessage)
	wired bool
}

// New is the phone's ear.
func New() *Ear { return &Ear{} }

// Available is whether the phone has a recognizer; the permissions are asked at the first Start.
func (e *Ear) Available(ctx context.Context) (bool, error) {
	p := mygo.Native(pluginID)
	if !p.Available() {
		return false, nil
	}
	var out struct {
		Available bool `json:"available"`
	}
	err := p.Call(ctx, "available", nil, &out)
	return err == nil && out.Available, err
}

// Start opens the ear: heard gets its events, on the main thread, until a final or an error.
func (e *Ear) Start(ctx context.Context, heard func(json.RawMessage)) error {
	p := mygo.Native(pluginID)
	if !p.Available() {
		return errors.ErrUnsupported
	}
	e.mu.Lock()
	e.heard = heard
	if !e.wired {
		e.wired = true
		p.On("heard", e.deliver)
	}
	e.mu.Unlock()
	err := p.Call(ctx, "start", nil, nil)
	if err != nil {
		e.mu.Lock()
		e.heard = nil
		e.mu.Unlock()
	}
	return err
}

// Stop closes the ear: what it heard comes as the final words.
func (e *Ear) Stop(ctx context.Context) error {
	p := mygo.Native(pluginID)
	if !p.Available() {
		return errors.ErrUnsupported
	}
	return p.Call(ctx, "stop", nil, nil)
}

// deliver hands one event to the hearing it belongs to; a final or an error ends it.
func (e *Ear) deliver(raw []byte) {
	var ev Event
	if json.Unmarshal(raw, &ev) != nil {
		return
	}
	e.mu.Lock()
	fn := e.heard
	if ev.Kind == "final" || ev.Kind == "error" {
		e.heard = nil
	}
	e.mu.Unlock()
	if fn != nil {
		fn(json.RawMessage(raw))
	}
}
