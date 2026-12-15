package app

import (
	"context"
	"encoding/json"
	"strings"
	"sync"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// promptSource is the fixture with the prompt's roads: presets, menu answers, the voice, the ear,
// attachments and the making of cards. Everything it is asked is recorded under its lock.
type promptSource struct {
	*accountSource
	pmu     sync.Mutex
	answers []source.MenuAnswer
	spoken  []string
	made    []map[string]any
	ear     []string
}

func (p *promptSource) ListPresets(context.Context) ([]source.Preset, error) {
	return []source.Preset{{Name: "Claude Code", Command: "claude"}, {Name: "Codex", Command: "codex", HasLaunch: true,
		Launch: &source.LaunchOffer{Harness: "codex", Model: []string{"gpt-5.5"}, Effort: []string{"low", "high"}}}, {Name: "Shell", Command: ""},
		{Name: "Release Team", Command: "cookrew call · Release Team"}}, nil
}
func (p *promptSource) AnswerMenu(_ context.Context, _ string, a source.MenuAnswer) (source.MenuResult, error) {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	p.answers = append(p.answers, a)
	return source.MenuResult{OK: true}, nil
}
func (p *promptSource) SpeakAvailable(context.Context) (bool, error) { return true, nil }
func (p *promptSource) SpeakAudio(_ context.Context, _, text, _ string) ([]byte, string, error) {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	p.spoken = append(p.spoken, text)
	return []byte("not audio"), "audio/wav", nil
}
func (p *promptSource) SpeakCancel(string) {}
func (p *promptSource) SaveAttachment(_ context.Context, name string, _ []byte) (string, error) {
	return "/tmp/att/" + name, nil
}
func (p *promptSource) ListenAvailable(context.Context) (bool, error) { return true, nil }
func (p *promptSource) ListenStart(context.Context) (bool, error) {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	p.ear = append(p.ear, "start")
	return true, nil
}
func (p *promptSource) ListenStop(context.Context) error {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	p.ear = append(p.ear, "stop")
	return nil
}
func (p *promptSource) CreateTerminal(_ context.Context, opts map[string]any) (json.RawMessage, error) {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	p.made = append(p.made, opts)
	return json.RawMessage(`{"id":"made-1"}`), nil
}
func (p *promptSource) AddNode(context.Context, map[string]any) (json.RawMessage, error) {
	return json.RawMessage(`{}`), nil
}

// snapshot reads what was recorded, under the lock.
func (p *promptSource) snapshot() (answers []source.MenuAnswer, spoken []string, made []map[string]any, ear []string) {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	return append([]source.MenuAnswer(nil), p.answers...), append([]string(nil), p.spoken...),
		append([]map[string]any(nil), p.made...), append([]string(nil), p.ear...)
}

func (a *accountSource) typedNow() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return strings.Join(a.typed, "|")
}

// The box in an agent's full view: the menu it waits on is answered by a tap and by a key, the
// who-picker moves the words, × lets go and the words make a new agent; the keys, the paste,
// the paperclip, spoken replies and dictation each do what they say.
