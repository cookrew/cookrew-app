//go:build !js

package crash

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
)

// Kinds, as src/shared/crash-report.ts names them.
const (
	KindJSException = "js-exception"
	KindJSRejection = "js-rejection"
	KindGoPanic     = "go-panic"
	KindUncleanExit = "unclean-exit"
	KindDaemonExit  = "daemon-exit"
	KindUserReport  = "user-report"
	schema          = 1
	attachmentMax   = 64 * 1024
	keptReports     = 20
	keptSent        = 50
	DirName         = "crash-reports"
	sentDir         = "sent"
	prefsFile       = "prefs.json"
	runningFile     = "running.json"
	panicFile       = "go-crash.txt"
	recoveredFile   = "recovered.json"
	logTailLines    = 200
)

// Attachment is a plain-text file sent beside the event.
type Attachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Text        string `json:"text"`
}

// Report is one file in the folder (src/shared/crash-report.ts · CrashReportFile).
type Report struct {
	Schema      int             `json:"schema"`
	ID          string          `json:"id"`
	Kind        string          `json:"kind"`
	CreatedAt   string          `json:"createdAt"`
	PID         int             `json:"pid,omitempty"`
	Event       json.RawMessage `json:"event"`
	Attachments []Attachment    `json:"attachments"`
}

// Mode is the person's standing answer: ask (the default), always send, never ask.
type Mode string

const (
	ModeAsk    Mode = "ask"
	ModeAlways Mode = "always"
	ModeNever  Mode = "never"
)

var eventID = regexp.MustCompile(`^[0-9a-f]{32}$`)

// Store is the folder: <COOKREW_HOME>/crash-reports.
type Store struct {
	Dir string
	mu  sync.Mutex
}

func (s *Store) path(name string) string { return filepath.Join(s.Dir, name) }

func writeAtomic(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	if err := os.Chmod(tmp.Name(), 0o600); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// Write puts a report in the folder, keeping only the newest few.
func (s *Store) Write(r Report) error {
	if !eventID.MatchString(r.ID) {
		return errors.New("crash: a report's id is a 32-hex event id")
	}
	data, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := writeAtomic(s.path(r.ID+".json"), data); err != nil {
		return err
	}
	s.trim(s.Dir, keptReports)
	return nil
}

func reportNames(dir string) []string {
	entries, _ := os.ReadDir(dir)
	var names []string
	for _, e := range entries {
		if n := e.Name(); !e.IsDir() && strings.HasSuffix(n, ".json") && eventID.MatchString(strings.TrimSuffix(n, ".json")) {
			names = append(names, n)
		}
	}
	return names
}

// trim keeps the newest keep reports in dir (by modification time).
func (s *Store) trim(dir string, keep int) {
	names := reportNames(dir)
	if len(names) <= keep {
		return
	}
	type aged struct {
		name string
		mod  int64
	}
	all := make([]aged, 0, len(names))
	for _, n := range names {
		info, err := os.Stat(filepath.Join(dir, n))
		if err != nil {
			continue
		}
		all = append(all, aged{n, info.ModTime().UnixNano()})
	}
	sort.Slice(all, func(i, j int) bool { return all[i].mod > all[j].mod })
	for _, a := range all[min(keep, len(all)):] {
		os.Remove(filepath.Join(dir, a.name))
	}
}

// Load reads one report.
func (s *Store) Load(id string) (Report, error) {
	var r Report
	if !eventID.MatchString(id) {
		return r, errors.New("crash: no such report")
	}
	data, err := os.ReadFile(s.path(id + ".json"))
	if err != nil {
		return r, err
	}
	if err := json.Unmarshal(data, &r); err != nil {
		return r, err
	}
	if r.Schema != schema || r.ID != id || len(r.Event) == 0 {
		return r, errors.New("crash: not a report this app can read")
	}
	return r, nil
}

// Pending is every readable report waiting for an answer, oldest first.
func (s *Store) Pending() []Report {
	var out []Report
	for _, n := range reportNames(s.Dir) {
		if r, err := s.Load(strings.TrimSuffix(n, ".json")); err == nil {
			out = append(out, r)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].CreatedAt < out[j].CreatedAt })
	return out
}

// Discard forgets a report the person chose not to send.
func (s *Store) Discard(id string) error {
	if !eventID.MatchString(id) {
		return errors.New("crash: no such report")
	}
	err := os.Remove(s.path(id + ".json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// MarkSent moves a sent report into sent/, where the daemon's usage counts
// find it once (src/main/usage.ts · countSentReports).
func (s *Store) MarkSent(id string) error {
	if !eventID.MatchString(id) {
		return errors.New("crash: no such report")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dir := s.path(sentDir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := os.Rename(s.path(id+".json"), filepath.Join(dir, id+".json")); err != nil {
		return err
	}
	s.trim(dir, keptSent)
	return nil
}

// Mode reads the standing answer; anything unreadable is "ask".
func (s *Store) Mode() Mode {
	var p struct {
		Mode Mode `json:"mode"`
	}
	data, err := os.ReadFile(s.path(prefsFile))
	if err != nil || json.Unmarshal(data, &p) != nil {
		return ModeAsk
	}
	switch p.Mode {
	case ModeAlways, ModeNever:
		return p.Mode
	}
	return ModeAsk
}

// SetMode keeps the standing answer.
func (s *Store) SetMode(m Mode) error {
	switch m {
	case ModeAsk, ModeAlways, ModeNever:
	default:
		return errors.New("crash: no such mode")
	}
	data, _ := json.Marshal(map[string]Mode{"mode": m})
	return writeAtomic(s.path(prefsFile), data)
}

// tailText keeps the end of text: the end is what failed.
func tailText(text string) string {
	if len(text) <= attachmentMax {
		return text
	}
	return text[len(text)-attachmentMax:]
}
