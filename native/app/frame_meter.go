package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"time"
)

// The frame meter: a minute in which the window was built many times leaves its counts in
// a small file (frame-meter.json in the app's cache folder, written over each time), so a
// machine whose app is busy while nothing seems to move can say what asked for the frames.
// A quiet minute writes nothing.
const (
	frameMeterEvery = time.Minute
	frameMeterMany  = 600 // built frames in a minute worth a record: ten a second
	frameMeterFile  = "frame-meter.json"
)

// frameGaps are the times between two built frames the meter tells apart: frames at the
// display's rate, at the faces' rate, and slower ones.
var frameGaps = [...]struct {
	under time.Duration
	name  string
}{{12 * time.Millisecond, "under12ms"}, {30 * time.Millisecond, "under30ms"}, {60 * time.Millisecond, "under60ms"},
	{250 * time.Millisecond, "under250ms"}, {0, "slower"}}

type frameMeter struct {
	mu         sync.Mutex
	from, last time.Time
	builds     int
	gaps       [len(frameGaps)]int
	asks       map[string]int // updates asked of the window, by the line asking
	heard      map[string]int // changes off the stream, by kind
	write      func(frameRecord)
}

// frameRecord is a minute's counts as the file holds them.
type frameRecord struct {
	At      string         `json:"at"`
	Seconds float64        `json:"seconds"`
	Builds  int            `json:"builds"`
	Gaps    map[string]int `json:"gaps"`
	Asks    map[string]int `json:"asks"`
	Heard   map[string]int `json:"heard"`
}

// built counts a frame built at now, and ends the minute when it is over.
func (m *frameMeter) built(now time.Time) {
	m.mu.Lock()
	if m.from.IsZero() {
		m.from = now
	}
	if !m.last.IsZero() {
		gap := now.Sub(m.last)
		for i, g := range frameGaps {
			if g.under == 0 || gap < g.under {
				m.gaps[i]++
				break
			}
		}
	}
	m.builds, m.last = m.builds+1, now
	var rec *frameRecord
	if now.Sub(m.from) >= frameMeterEvery {
		rec = m.end(now)
	}
	write := m.write
	m.mu.Unlock()
	if rec != nil {
		if write == nil {
			write = writeFrameRecord
		}
		go write(*rec)
	}
}

// end closes the minute and starts the next; it returns the record of a busy one. m.mu is held.
func (m *frameMeter) end(now time.Time) *frameRecord {
	var rec *frameRecord
	if m.builds >= frameMeterMany {
		gaps := map[string]int{}
		for i, g := range frameGaps {
			gaps[g.name] = m.gaps[i]
		}
		rec = &frameRecord{At: now.UTC().Format(time.RFC3339), Seconds: now.Sub(m.from).Seconds(),
			Builds: m.builds, Gaps: gaps, Asks: m.asks, Heard: m.heard}
	}
	m.from, m.builds, m.gaps, m.asks, m.heard = now, 0, [len(frameGaps)]int{}, nil, nil
	return rec
}

// counting is update, counted by the line that asks.
func (m *frameMeter) counting(update Updater) Updater {
	return func(fn func()) {
		site := "unknown"
		if _, file, line, ok := runtime.Caller(1); ok {
			site = filepath.Base(file) + ":" + strconv.Itoa(line)
		}
		m.mu.Lock()
		if m.asks == nil {
			m.asks = map[string]int{}
		}
		m.asks[site]++
		m.mu.Unlock()
		update(fn)
	}
}

// hears counts a change off the stream.
func (m *frameMeter) hears(kind string) {
	m.mu.Lock()
	if m.heard == nil {
		m.heard = map[string]int{}
	}
	m.heard[kind]++
	m.mu.Unlock()
}

// writeFrameRecord keeps the record in the app's cache folder; where there is none, as in a
// browser, it is dropped.
func writeFrameRecord(rec frameRecord) {
	dir, err := os.UserCacheDir()
	if err != nil {
		return
	}
	raw, err := json.MarshalIndent(rec, "", " ")
	if err != nil {
		return
	}
	dir = filepath.Join(dir, "Cookrew")
	if os.MkdirAll(dir, 0o700) != nil {
		return
	}
	_ = os.WriteFile(filepath.Join(dir, frameMeterFile), raw, 0o600)
}
